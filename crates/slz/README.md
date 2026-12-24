# slz — formato `.slz` v1

Snapshot auditável do signal-ledger: arquivo frio, portátil e verificável
do histórico (JSONL canônico das tabelas), com prova de integridade.

## O que é

- Formato binário versionado (`SLZ1`, v1) com **zstd dentro** (algoritmo 2),
  blocos independentes de até 4 MiB, **SHA-256 por bloco**, SHA-256 do
  conteúdo completo e **hash encadeado** com o snapshot anterior.
- `snapshot_hash`: prova determinística de 32 bytes derivada de
  `prev_hash + content_hash + tamanho + dicionário`. É o que um dia pode
  ir para fora (ex.: PDA na Solana) — dado comprimido fica fora da cadeia.
- Dicionário zstd **versionado e externo** (id + SHA-256 no cabeçalho),
  para snapshots pequenos; não vai embutido em cada arquivo.
- Descompressão verifica todos os hashes. Corrupção vira erro, nunca
  dado errado silencioso. O CLI só grava depois de conferir a ida e volta.
- Biblioteca Rust + CLI mínima (`compress`, `decompress`, `verify`,
  `inspect`) — o binário que a fase 2 (`archive:export`/`archive:verify`)
  vai invocar a partir do Node.

## O que não é

- **Não é um compressor novo.** O benchmark da fase 0 (2026-12-24) mediu o
  codec próprio (dicionário+referências, mesmo com Huffman/codificação
  aritmética) perdendo para gzip e zstd no corpus do ledger. Pelo critério
  combinado antes de construir, o formato nasceu com zstd dentro. O valor
  está no formato auditável, não em vencer o zstd.
- Não otimiza o banco quente: `security_signals`/`verified_fixes` no
  Postgres continuam consultáveis por tag/categoria. `.slz` é arquivo frio.
- Não comprime hash nem dado cifrado (parece ruído). Ordem certa:
  comprimir → cifrar (se um dia houver) → gravar a prova.
- Hoje o volume do ledger é pequeno; a economia absoluta é de KBs.
  O ganho atual é prova de conceito medida + formato de evidência.

## Números medidos (2026-12-24)

Corpus da fase 0: ledger **sintético fiel ao schema** (5.000 sinais +
500 fixes, JSONL canônico, 3.433.517 bytes). Sintético com templates é
mais repetitivo que o ledger real — taxas absolutas infladas para todos
os métodos; a comparação relativa é o que vale.

| método | bytes | taxa |
|---|---|---|
| gzip -9 | 214.242 | 16,03x |
| **`.slz` v1 (zstd -19, 1 bloco)** | **160.633** | **21,37x** |

- `.slz` **25,0% menor que gzip -9** (critério da fase 1: ≥15%).
- Descompressão **~305 MB/s** com verificação SHA-256 incluída
  (critério: ≥20 MB/s). Compressão ~1,1 MB/s no nível 19 — snapshot frio,
  aceitável; `--level` menor comprime mais rápido e maior.
- Round-trip bit a bit conferido por SHA-256 e `cmp`.

Reproduzir:

```sh
cargo run --release --example bench -- <arquivo-do-corpus>
cargo test --release
```

## Uso

```sh
cargo build --release
./target/release/slz compress ledger.jsonl snapshot-001.slz
./target/release/slz verify snapshot-001.slz
./target/release/slz decompress snapshot-001.slz ledger-restaurado.jsonl
# próximo snapshot encadeado no anterior:
./target/release/slz compress ledger2.jsonl snapshot-002.slz \
  --prev <snapshot_hash-do-001>
```

Como biblioteca: `slz::compress`, `slz::decompress`, `slz::verify`,
`slz::verify_chain`, `slz::inspect` (ver `src/lib.rs` para o layout
completo do formato).

## Determinismo

Mesma entrada + mesmas opções = mesmo arquivo, byte a byte, com a versão
de zstd fixada no `Cargo.lock`. `criado_em` é informativo e fica fora da
prova: o mesmo conteúdo na mesma posição da cadeia tem o mesmo
`snapshot_hash` independente de quando foi gerado ou do nível zstd.
