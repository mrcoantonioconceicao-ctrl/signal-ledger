use slz::{
    compress, decompress, inspect, sha256, verify, verify_chain, CompressOptions, Dictionary, Error,
};

fn fast_options() -> CompressOptions {
    CompressOptions {
        level: 3,
        ..Default::default()
    }
}

/// Gerador determinístico (xorshift64) — teste sem dependência e sem
/// aleatoriedade de verdade: mesma semente, mesmo dado, sempre.
fn pseudo_random(len: usize, mut state: u64) -> Vec<u8> {
    let mut out = Vec::with_capacity(len);
    while out.len() < len {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        out.extend_from_slice(&state.to_le_bytes());
    }
    out.truncate(len);
    out
}

/// JSONL no espírito do ledger: vocabulário fechado, repetitivo.
fn ledger_like(records: usize) -> Vec<u8> {
    let categories = [
        "PDA_VALIDATION",
        "SMART_CONTRACT_AUDIT",
        "ZERO_CODE_LIMIT",
        "ZK_PROOF",
    ];
    let mut out = String::new();
    for i in 0..records {
        out.push_str(&format!(
            "{{\"ast_tags\":[\"AST_PDA_SEEDS\",\"AST_PDA_BUMP\"],\"category\":\"{}\",\"github_issue_id\":{},\"html_url\":\"https://github.com/exemplo/repo/issues/{}\",\"is_true_positive\":null,\"raw_snippet\":\"seeds = [b\\\"vault\\\", authority.key().as_ref()], bump\",\"repo_full_name\":\"exemplo/repo\",\"title\":\"PDA bump validation issue {}\"}}\n",
            categories[i % categories.len()],
            1000 + i,
            1000 + i,
            i
        ));
    }
    out.into_bytes()
}

#[test]
fn round_trip_bordas() {
    for data in [
        Vec::new(),
        vec![0u8],
        vec![42u8],
        "acentuação e unicode: compressão sem perda ✓"
            .as_bytes()
            .to_vec(),
        ledger_like(1),
        ledger_like(500),
    ] {
        let packed = compress(&data, &fast_options()).unwrap();
        let restored = decompress(&packed, None).unwrap();
        assert_eq!(restored, data);
        assert_eq!(sha256(&restored), sha256(&data));
        let meta = verify(&packed, None).unwrap();
        assert_eq!(meta.original_len, data.len() as u64);
        assert_eq!(meta.content_hash, sha256(&data));
    }
}

#[test]
fn round_trip_varios_blocos() {
    let data = ledger_like(2_000);
    let options = CompressOptions {
        level: 3,
        block_size: 16 * 1024,
        ..Default::default()
    };
    let packed = compress(&data, &options).unwrap();
    let meta = inspect(&packed).unwrap();
    assert!(meta.block_count > 1, "esperava vários blocos");
    assert_eq!(decompress(&packed, None).unwrap(), data);
}

#[test]
fn dado_aleatorio_nao_explode() {
    // Dado incompressível sai ~do mesmo tamanho (cabeçalho+rodapé),
    // nunca muito maior.
    let data = pseudo_random(100_000, 0x1234_5678_9abc_def0);
    let packed = compress(&data, &fast_options()).unwrap();
    assert!(
        packed.len() < data.len() + 1024,
        "packed={} original={}",
        packed.len(),
        data.len()
    );
    assert_eq!(decompress(&packed, None).unwrap(), data);
}

#[test]
fn determinismo_mesma_entrada_mesmo_arquivo() {
    let data = ledger_like(1_000);
    let a = compress(&data, &CompressOptions::default()).unwrap();
    let b = compress(&data, &CompressOptions::default()).unwrap();
    assert_eq!(a, b);
    assert_eq!(
        inspect(&a).unwrap().snapshot_hash,
        inspect(&b).unwrap().snapshot_hash
    );
}

#[test]
fn criado_em_nao_muda_a_prova() {
    let data = ledger_like(100);
    let a = compress(&data, &fast_options()).unwrap();
    let b = compress(
        &data,
        &CompressOptions {
            created_at_unix_millis: 1_767_000_000_000,
            ..fast_options()
        },
    )
    .unwrap();
    assert_ne!(a, b, "criado_em entra no arquivo");
    assert_eq!(
        inspect(&a).unwrap().snapshot_hash,
        inspect(&b).unwrap().snapshot_hash,
        "mas não entra na prova"
    );
}

#[test]
fn corrupcao_e_detectada() {
    let data = ledger_like(500);
    let packed = compress(&data, &fast_options()).unwrap();

    // Flip de 1 bit no payload do primeiro bloco.
    let mut corrupted = packed.clone();
    let payload_start = corrupted.len() / 2;
    corrupted[payload_start] ^= 0x01;
    assert!(decompress(&corrupted, None).is_err());

    // Flip no hash do conteúdo (rodapé).
    let mut corrupted = packed.clone();
    let last = corrupted.len() - 40;
    corrupted[last] ^= 0x01;
    assert!(matches!(
        decompress(&corrupted, None),
        Err(Error::ContentHashMismatch)
    ));

    // Truncado, magic errado e bytes extras.
    assert!(matches!(
        decompress(&packed[..packed.len() - 10], None),
        Err(Error::Truncated) | Err(Error::TrailingBytes) | Err(Error::ContentHashMismatch)
    ));
    let mut corrupted = packed.clone();
    corrupted[0] = b'X';
    assert!(matches!(decompress(&corrupted, None), Err(Error::BadMagic)));
    let mut corrupted = packed.clone();
    corrupted.push(0);
    assert!(decompress(&corrupted, None).is_err());
}

#[test]
fn cadeia_de_snapshots() {
    let first = compress(&ledger_like(100), &fast_options()).unwrap();
    let first_meta = verify(&first, None).unwrap();
    assert_eq!(first_meta.prev_snapshot_hash, [0u8; 32]);

    let second = compress(
        &ledger_like(200),
        &CompressOptions {
            prev_snapshot_hash: first_meta.snapshot_hash,
            ..fast_options()
        },
    )
    .unwrap();
    let second_meta = verify_chain(&first, &second, None).unwrap();
    assert_eq!(second_meta.prev_snapshot_hash, first_meta.snapshot_hash);

    // Encadear no snapshot errado falha.
    let orphan = compress(
        &ledger_like(300),
        &CompressOptions {
            prev_snapshot_hash: [7u8; 32],
            ..fast_options()
        },
    )
    .unwrap();
    assert!(matches!(
        verify_chain(&first, &orphan, None),
        Err(Error::ChainMismatch)
    ));
}

#[test]
fn dicionario_versionado() {
    let dict = Dictionary::new(1, ledger_like(50)).unwrap();
    let data = ledger_like(20);
    let packed = compress(
        &data,
        &CompressOptions {
            dictionary: Some(dict.clone()),
            ..fast_options()
        },
    )
    .unwrap();
    let meta = inspect(&packed).unwrap();
    assert_eq!(meta.dictionary_id, 1);
    assert_eq!(meta.dictionary_hash, dict.hash());

    // Sem dicionário: erro claro. Com o errado: erro claro.
    assert!(matches!(
        decompress(&packed, None),
        Err(Error::DictionaryRequired { id: 1 })
    ));
    let wrong = Dictionary::new(1, b"outro vocabulario".to_vec()).unwrap();
    assert!(matches!(
        decompress(&packed, Some(&wrong)),
        Err(Error::DictionaryMismatch { id: 1 })
    ));
    // Com o certo: round-trip.
    assert_eq!(decompress(&packed, Some(&dict)).unwrap(), data);
}

#[test]
fn taxa_no_corpus_tipo_ledger() {
    // Sanidade de taxa (o número oficial vem do example bench sobre o
    // corpus da fase 0): JSONL repetitivo tem que encolher muito.
    let data = ledger_like(5_000);
    let packed = compress(&data, &CompressOptions::default()).unwrap();
    assert!(
        packed.len() * 5 < data.len(),
        "esperava pelo menos 5x: {} -> {}",
        data.len(),
        packed.len()
    );
    assert_eq!(decompress(&packed, None).unwrap(), data);
}
