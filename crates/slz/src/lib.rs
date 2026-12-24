//! Formato `.slz` v1 — snapshot auditável do signal-ledger.
//!
//! Decisão da fase 0 (benchmark em 2026-12-24): o codec próprio
//! (dicionário+referências, mesmo com Huffman/aritmética) perdeu para
//! gzip e zstd no corpus do ledger. Por isso o `.slz` **não reinventa o
//! motor de compressão**: usa zstd dentro de um formato com prova de
//! integridade. O valor está no formato, não em vencer o zstd.
//!
//! Layout v1 (inteiros little-endian):
//!
//! ```text
//! cabeçalho
//!   magic            4 bytes   "SLZ1"
//!   versão           u8        1
//!   algoritmo        u8        2 = zstd
//!   criado_em        i64       unix millis, informativo (0 = não informado);
//!                              fora do hash do snapshot
//!   dicionário_id    u32       0 = sem dicionário; >0 = dicionário
//!                              versionado externo (não embutido no arquivo)
//!   dicionário_hash  32 bytes  SHA-256 do dicionário, ou zeros
//!   block_size       u32       tamanho máximo do bloco original
//!   block_count      u64
//!   original_len     u64
//! blocos[block_count]
//!   len_original     u32
//!   len_comprimido   u32
//!   sha256_original  32 bytes  SHA-256 do bloco antes de comprimir
//!   payload          len_comprimido bytes (frame zstd, com checksum)
//! rodapé
//!   content_hash     32 bytes  SHA-256 do conteúdo original completo
//!   prev_hash        32 bytes  snapshot_hash do snapshot anterior,
//!                              ou zeros no primeiro da cadeia
//! ```
//!
//! `snapshot_hash` (a prova de 32 bytes que um dia pode ir para fora,
//! ex.: PDA na Solana) é derivado de forma determinística de
//! `prev_hash + content_hash + original_len + dicionário_id +
//! dicionário_hash`. Não depende de `criado_em` nem do nível zstd:
//! o mesmo conteúdo, na mesma posição da cadeia, tem a mesma prova.
//!
//! Regras do formato:
//! - Comprimir antes de cifrar/gravar prova; nunca comprimir hash nem
//!   dado cifrado (parece ruído, não encolhe).
//! - Descompressão verifica SHA-256 de cada bloco e do conteúdo
//!   completo. Corrupção vira erro, nunca dado errado silencioso.
//! - Mesma entrada + mesmas opções = mesmo arquivo, byte a byte
//!   (com a versão de zstd fixada no `Cargo.lock`).

use sha2::{Digest, Sha256};
use std::fmt;

pub const MAGIC: &[u8; 4] = b"SLZ1";
pub const VERSION: u8 = 1;
pub const ALGORITHM_ZSTD: u8 = 2;
/// Nível padrão: snapshot frio, comprimir devagar é aceitável
/// (benchmark fase 0: zstd -19 foi 24,4% menor que gzip -9 no corpus).
pub const DEFAULT_LEVEL: i32 = 19;
/// Bloco padrão de 4 MiB: snapshots típicos do ledger cabem num bloco só
/// (melhor taxa); snapshots grandes ganham verificação por trecho.
pub const DEFAULT_BLOCK_SIZE: usize = 4 * 1024 * 1024;

const HEADER_LEN: usize = 4 + 1 + 1 + 8 + 4 + 32 + 4 + 8 + 8;
const BLOCK_HEADER_LEN: usize = 4 + 4 + 32;
const FOOTER_LEN: usize = 32 + 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    Truncated,
    BadMagic,
    UnsupportedVersion(u8),
    UnsupportedAlgorithm(u8),
    InvalidOptions(String),
    /// O arquivo exige um dicionário e nenhum foi fornecido.
    DictionaryRequired {
        id: u32,
    },
    /// O dicionário fornecido não é o que o arquivo declara.
    DictionaryMismatch {
        id: u32,
    },
    BlockHashMismatch {
        block: u64,
    },
    ContentHashMismatch,
    ChainMismatch,
    TrailingBytes,
    Zstd(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Truncated => write!(f, "arquivo .slz truncado"),
            Error::BadMagic => write!(f, "magic inválido: não é um arquivo .slz"),
            Error::UnsupportedVersion(v) => write!(f, "versão .slz não suportada: {v}"),
            Error::UnsupportedAlgorithm(a) => write!(f, "algoritmo .slz não suportado: {a}"),
            Error::InvalidOptions(msg) => write!(f, "opções inválidas: {msg}"),
            Error::DictionaryRequired { id } => {
                write!(f, "snapshot exige o dicionário versionado id={id}")
            }
            Error::DictionaryMismatch { id } => {
                write!(
                    f,
                    "dicionário fornecido não confere com o id={id} do snapshot"
                )
            }
            Error::BlockHashMismatch { block } => {
                write!(f, "SHA-256 do bloco {block} não confere (corrupção)")
            }
            Error::ContentHashMismatch => {
                write!(f, "SHA-256 do conteúdo completo não confere (corrupção)")
            }
            Error::ChainMismatch => {
                write!(f, "prev_hash não aponta para o snapshot anterior informado")
            }
            Error::TrailingBytes => write!(f, "bytes extras após o rodapé .slz"),
            Error::Zstd(msg) => write!(f, "erro zstd: {msg}"),
        }
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

/// Dicionário zstd versionado, guardado fora do arquivo (ex.: no repo).
/// O snapshot registra `id` + SHA-256; descomprimir exige o mesmo
/// dicionário, conferido pelo hash.
#[derive(Debug, Clone)]
pub struct Dictionary {
    pub id: u32,
    pub bytes: Vec<u8>,
}

impl Dictionary {
    pub fn new(id: u32, bytes: Vec<u8>) -> Result<Self> {
        if id == 0 {
            return Err(Error::InvalidOptions(
                "dicionário_id 0 é reservado para 'sem dicionário'".into(),
            ));
        }
        if bytes.is_empty() {
            return Err(Error::InvalidOptions("dicionário vazio".into()));
        }
        Ok(Self { id, bytes })
    }

    pub fn hash(&self) -> [u8; 32] {
        sha256(&self.bytes)
    }
}

#[derive(Debug, Clone)]
pub struct CompressOptions {
    pub level: i32,
    pub block_size: usize,
    pub dictionary: Option<Dictionary>,
    /// `snapshot_hash` do snapshot anterior; zeros no primeiro.
    pub prev_snapshot_hash: [u8; 32],
    /// Informativo; 0 = não informado. Fora do hash do snapshot.
    pub created_at_unix_millis: i64,
}

impl Default for CompressOptions {
    fn default() -> Self {
        Self {
            level: DEFAULT_LEVEL,
            block_size: DEFAULT_BLOCK_SIZE,
            dictionary: None,
            prev_snapshot_hash: [0u8; 32],
            created_at_unix_millis: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Metadata {
    pub version: u8,
    pub algorithm: u8,
    pub created_at_unix_millis: i64,
    pub dictionary_id: u32,
    pub dictionary_hash: [u8; 32],
    pub block_size: u32,
    pub block_count: u64,
    pub original_len: u64,
    pub content_hash: [u8; 32],
    pub prev_snapshot_hash: [u8; 32],
    pub snapshot_hash: [u8; 32],
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher.finalize().into()
}

fn snapshot_hash(
    prev: &[u8; 32],
    content_hash: &[u8; 32],
    original_len: u64,
    dictionary_id: u32,
    dictionary_hash: &[u8; 32],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"SLZ1-snapshot-v1");
    hasher.update(prev);
    hasher.update(content_hash);
    hasher.update(original_len.to_le_bytes());
    hasher.update(dictionary_id.to_le_bytes());
    hasher.update(dictionary_hash);
    hasher.finalize().into()
}

pub fn compress(data: &[u8], options: &CompressOptions) -> Result<Vec<u8>> {
    if options.block_size == 0 || options.block_size > u32::MAX as usize {
        return Err(Error::InvalidOptions(
            "block_size deve estar entre 1 e u32::MAX".into(),
        ));
    }
    let (dictionary_id, dictionary_hash) = match &options.dictionary {
        Some(dict) => (dict.id, dict.hash()),
        None => (0, [0u8; 32]),
    };
    let blocks: Vec<&[u8]> = if data.is_empty() {
        Vec::new()
    } else {
        data.chunks(options.block_size).collect()
    };

    let mut out = Vec::with_capacity(HEADER_LEN + FOOTER_LEN + data.len() / 2);
    out.extend_from_slice(MAGIC);
    out.push(VERSION);
    out.push(ALGORITHM_ZSTD);
    out.extend_from_slice(&options.created_at_unix_millis.to_le_bytes());
    out.extend_from_slice(&dictionary_id.to_le_bytes());
    out.extend_from_slice(&dictionary_hash);
    out.extend_from_slice(&(options.block_size as u32).to_le_bytes());
    out.extend_from_slice(&(blocks.len() as u64).to_le_bytes());
    out.extend_from_slice(&(data.len() as u64).to_le_bytes());

    for block in &blocks {
        let payload = zstd_compress(block, options)?;
        out.extend_from_slice(&(block.len() as u32).to_le_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&sha256(block));
        out.extend_from_slice(&payload);
    }

    out.extend_from_slice(&sha256(data));
    out.extend_from_slice(&options.prev_snapshot_hash);
    Ok(out)
}

fn zstd_compress(block: &[u8], options: &CompressOptions) -> Result<Vec<u8>> {
    let mut encoder = match &options.dictionary {
        Some(dict) => zstd::bulk::Compressor::with_dictionary(options.level, &dict.bytes)
            .map_err(|e| Error::Zstd(e.to_string()))?,
        None => {
            zstd::bulk::Compressor::new(options.level).map_err(|e| Error::Zstd(e.to_string()))?
        }
    };
    encoder
        .set_pledged_src_size(Some(block.len() as u64))
        .map_err(|e| Error::Zstd(e.to_string()))?;
    encoder
        .include_checksum(true)
        .map_err(|e| Error::Zstd(e.to_string()))?;
    encoder
        .compress(block)
        .map_err(|e| Error::Zstd(e.to_string()))
}

struct Parsed<'a> {
    metadata: Metadata,
    /// (len_original, sha256_original, payload) por bloco.
    blocks: Vec<(u32, [u8; 32], &'a [u8])>,
}

fn parse(bytes: &[u8]) -> Result<Parsed<'_>> {
    if bytes.len() < HEADER_LEN + FOOTER_LEN {
        return Err(Error::Truncated);
    }
    if &bytes[0..4] != MAGIC {
        return Err(Error::BadMagic);
    }
    let version = bytes[4];
    if version != VERSION {
        return Err(Error::UnsupportedVersion(version));
    }
    let algorithm = bytes[5];
    if algorithm != ALGORITHM_ZSTD {
        return Err(Error::UnsupportedAlgorithm(algorithm));
    }
    let created_at_unix_millis = i64::from_le_bytes(bytes[6..14].try_into().unwrap());
    let dictionary_id = u32::from_le_bytes(bytes[14..18].try_into().unwrap());
    let dictionary_hash: [u8; 32] = bytes[18..50].try_into().unwrap();
    let block_size = u32::from_le_bytes(bytes[50..54].try_into().unwrap());
    let block_count = u64::from_le_bytes(bytes[54..62].try_into().unwrap());
    let original_len = u64::from_le_bytes(bytes[62..70].try_into().unwrap());

    let footer_start = bytes.len() - FOOTER_LEN;
    let content_hash: [u8; 32] = bytes[footer_start..footer_start + 32].try_into().unwrap();
    let prev_snapshot_hash: [u8; 32] = bytes[footer_start + 32..footer_start + 64]
        .try_into()
        .unwrap();

    let mut offset = HEADER_LEN;
    let mut blocks = Vec::new();
    let mut total_original: u64 = 0;
    for _ in 0..block_count {
        if offset + BLOCK_HEADER_LEN > footer_start {
            return Err(Error::Truncated);
        }
        let len_original = u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap());
        let len_comprimido =
            u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let block_hash: [u8; 32] = bytes[offset + 8..offset + 40].try_into().unwrap();
        offset += BLOCK_HEADER_LEN;
        if offset + len_comprimido > footer_start {
            return Err(Error::Truncated);
        }
        let payload = &bytes[offset..offset + len_comprimido];
        offset += len_comprimido;
        total_original += len_original as u64;
        blocks.push((len_original, block_hash, payload));
    }
    if offset != footer_start {
        return Err(Error::TrailingBytes);
    }
    if total_original != original_len {
        return Err(Error::ContentHashMismatch);
    }

    let metadata = Metadata {
        version,
        algorithm,
        created_at_unix_millis,
        dictionary_id,
        dictionary_hash,
        block_size,
        block_count,
        original_len,
        content_hash,
        prev_snapshot_hash,
        snapshot_hash: snapshot_hash(
            &prev_snapshot_hash,
            &content_hash,
            original_len,
            dictionary_id,
            &dictionary_hash,
        ),
    };
    Ok(Parsed { metadata, blocks })
}

/// Lê cabeçalho/rodapé e valida a estrutura, sem descomprimir.
/// Não prova o conteúdo — para isso use [`verify`] ou [`decompress`].
pub fn inspect(bytes: &[u8]) -> Result<Metadata> {
    Ok(parse(bytes)?.metadata)
}

fn check_dictionary(metadata: &Metadata, dictionary: Option<&Dictionary>) -> Result<()> {
    if metadata.dictionary_id == 0 {
        return Ok(());
    }
    match dictionary {
        None => Err(Error::DictionaryRequired {
            id: metadata.dictionary_id,
        }),
        Some(dict)
            if dict.id != metadata.dictionary_id || dict.hash() != metadata.dictionary_hash =>
        {
            Err(Error::DictionaryMismatch {
                id: metadata.dictionary_id,
            })
        }
        Some(_) => Ok(()),
    }
}

/// Descomprime verificando SHA-256 de cada bloco e do conteúdo
/// completo. Qualquer divergência é erro; nunca retorna dado errado.
pub fn decompress(bytes: &[u8], dictionary: Option<&Dictionary>) -> Result<Vec<u8>> {
    let parsed = parse(bytes)?;
    check_dictionary(&parsed.metadata, dictionary)?;

    let mut out = Vec::with_capacity(parsed.metadata.original_len as usize);
    for (index, (len_original, block_hash, payload)) in parsed.blocks.iter().enumerate() {
        let block = zstd_decompress(payload, *len_original as usize, dictionary)?;
        if block.len() != *len_original as usize || sha256(&block) != *block_hash {
            return Err(Error::BlockHashMismatch {
                block: index as u64,
            });
        }
        out.extend_from_slice(&block);
    }
    if sha256(&out) != parsed.metadata.content_hash {
        return Err(Error::ContentHashMismatch);
    }
    Ok(out)
}

fn zstd_decompress(
    payload: &[u8],
    capacity: usize,
    dictionary: Option<&Dictionary>,
) -> Result<Vec<u8>> {
    let mut decoder = match dictionary {
        Some(dict) => zstd::bulk::Decompressor::with_dictionary(&dict.bytes)
            .map_err(|e| Error::Zstd(e.to_string()))?,
        None => zstd::bulk::Decompressor::new().map_err(|e| Error::Zstd(e.to_string()))?,
    };
    decoder
        .decompress(payload, capacity)
        .map_err(|e| Error::Zstd(e.to_string()))
}

/// Verifica o snapshot por completo (descomprime e confere todos os
/// hashes) e retorna os metadados, incluindo a prova `snapshot_hash`.
pub fn verify(bytes: &[u8], dictionary: Option<&Dictionary>) -> Result<Metadata> {
    let metadata = inspect(bytes)?;
    let data = decompress(bytes, dictionary)?;
    debug_assert_eq!(data.len() as u64, metadata.original_len);
    Ok(metadata)
}

/// Verifica dois snapshots e o encadeamento entre eles:
/// `current.prev_snapshot_hash` deve ser o `snapshot_hash` de `previous`.
pub fn verify_chain(
    previous: &[u8],
    current: &[u8],
    dictionary: Option<&Dictionary>,
) -> Result<Metadata> {
    let previous_meta = verify(previous, dictionary)?;
    let current_meta = verify(current, dictionary)?;
    if current_meta.prev_snapshot_hash != previous_meta.snapshot_hash {
        return Err(Error::ChainMismatch);
    }
    Ok(current_meta)
}

pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn hash_from_hex(text: &str) -> Result<[u8; 32]> {
    let text = text.trim();
    if text.len() != 64 {
        return Err(Error::InvalidOptions(
            "hash deve ter 64 caracteres hexadecimais".into(),
        ));
    }
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16)
            .map_err(|_| Error::InvalidOptions("hash hexadecimal inválido".into()))?;
    }
    Ok(out)
}
