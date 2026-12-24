//! CLI mínima do `.slz` — é o binário que a fase 2 (archive:export /
//! archive:verify no signal-ledger) vai invocar.
//!
//! Uso:
//!   slz compress <entrada> <saida.slz> [--level N] [--prev <hash-hex>]
//!                                      [--dict-id N --dict <arquivo>]
//!   slz decompress <entrada.slz> <saida> [--dict-id N --dict <arquivo>]
//!   slz verify <entrada.slz> [--dict-id N --dict <arquivo>]
//!   slz inspect <entrada.slz>

use slz::{
    compress, decompress, hash_from_hex, inspect, to_hex, verify, CompressOptions, Dictionary,
};
use std::process::ExitCode;

fn main() -> ExitCode {
    match run(std::env::args().skip(1).collect()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("erro: {msg}");
            ExitCode::FAILURE
        }
    }
}

struct Args {
    positional: Vec<String>,
    level: Option<i32>,
    prev: Option<String>,
    dict_id: Option<u32>,
    dict_path: Option<String>,
}

fn parse_args(raw: Vec<String>) -> Result<Args, String> {
    let mut args = Args {
        positional: Vec::new(),
        level: None,
        prev: None,
        dict_id: None,
        dict_path: None,
    };
    let mut iter = raw.into_iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--level" => {
                args.level = Some(
                    iter.next()
                        .ok_or("--level exige um valor")?
                        .parse()
                        .map_err(|_| "--level deve ser um inteiro")?,
                );
            }
            "--prev" => args.prev = Some(iter.next().ok_or("--prev exige um hash hex")?),
            "--dict-id" => {
                args.dict_id = Some(
                    iter.next()
                        .ok_or("--dict-id exige um valor")?
                        .parse()
                        .map_err(|_| "--dict-id deve ser um inteiro positivo")?,
                );
            }
            "--dict" => args.dict_path = Some(iter.next().ok_or("--dict exige um arquivo")?),
            other => args.positional.push(other.to_string()),
        }
    }
    Ok(args)
}

fn load_dictionary(args: &Args) -> Result<Option<Dictionary>, String> {
    match (&args.dict_id, &args.dict_path) {
        (None, None) => Ok(None),
        (Some(id), Some(path)) => {
            let bytes = std::fs::read(path).map_err(|e| format!("lendo dicionário: {e}"))?;
            Dictionary::new(*id, bytes)
                .map(Some)
                .map_err(|e| e.to_string())
        }
        _ => Err("--dict-id e --dict devem ser usados juntos".into()),
    }
}

fn print_metadata(meta: &slz::Metadata) {
    println!("versao={}", meta.version);
    println!("algoritmo={} (zstd)", meta.algorithm);
    println!("criado_em_unix_millis={}", meta.created_at_unix_millis);
    println!("dicionario_id={}", meta.dictionary_id);
    println!("blocos={}", meta.block_count);
    println!("original_bytes={}", meta.original_len);
    println!("content_hash={}", to_hex(&meta.content_hash));
    println!("prev_snapshot_hash={}", to_hex(&meta.prev_snapshot_hash));
    println!("snapshot_hash={}", to_hex(&meta.snapshot_hash));
}

fn run(raw: Vec<String>) -> Result<(), String> {
    let args = parse_args(raw)?;
    let command = args.positional.first().map(String::as_str).unwrap_or("");
    match command {
        "compress" => {
            let (input, output) = two_paths(&args)?;
            let data = std::fs::read(input).map_err(|e| format!("lendo entrada: {e}"))?;
            let mut options = CompressOptions {
                dictionary: load_dictionary(&args)?,
                ..Default::default()
            };
            if let Some(level) = args.level {
                options.level = level;
            }
            if let Some(prev) = &args.prev {
                options.prev_snapshot_hash = hash_from_hex(prev).map_err(|e| e.to_string())?;
            }
            let packed = compress(&data, &options).map_err(|e| e.to_string())?;
            // Verificação de ida e volta obrigatória antes de gravar:
            // snapshot que não volta igual nunca chega ao disco.
            let restored = decompress(&packed, options.dictionary.as_ref())
                .map_err(|e| format!("verificação de ida e volta falhou: {e}"))?;
            if restored != data {
                return Err("verificação de ida e volta falhou: conteúdo divergiu".into());
            }
            std::fs::write(output, &packed).map_err(|e| format!("gravando saída: {e}"))?;
            println!("original_bytes={}", data.len());
            println!("slz_bytes={}", packed.len());
            print_metadata(&inspect(&packed).map_err(|e| e.to_string())?);
            Ok(())
        }
        "decompress" => {
            let (input, output) = two_paths(&args)?;
            let packed = std::fs::read(input).map_err(|e| format!("lendo entrada: {e}"))?;
            let dictionary = load_dictionary(&args)?;
            let data = decompress(&packed, dictionary.as_ref()).map_err(|e| e.to_string())?;
            std::fs::write(output, &data).map_err(|e| format!("gravando saída: {e}"))?;
            println!("restaurado_bytes={}", data.len());
            Ok(())
        }
        "verify" => {
            let input = one_path(&args)?;
            let packed = std::fs::read(input).map_err(|e| format!("lendo entrada: {e}"))?;
            let dictionary = load_dictionary(&args)?;
            let meta = verify(&packed, dictionary.as_ref()).map_err(|e| e.to_string())?;
            println!("verificacao=OK");
            print_metadata(&meta);
            Ok(())
        }
        "inspect" => {
            let input = one_path(&args)?;
            let packed = std::fs::read(input).map_err(|e| format!("lendo entrada: {e}"))?;
            print_metadata(&inspect(&packed).map_err(|e| e.to_string())?);
            Ok(())
        }
        _ => Err(
            "uso: slz compress|decompress|verify|inspect ... (ver cabeçalho de src/main.rs)".into(),
        ),
    }
}

fn one_path(args: &Args) -> Result<&str, String> {
    args.positional
        .get(1)
        .map(String::as_str)
        .ok_or_else(|| "falta o caminho do arquivo".to_string())
}

fn two_paths(args: &Args) -> Result<(&str, &str), String> {
    Ok((
        one_path(args)?,
        args.positional
            .get(2)
            .map(String::as_str)
            .ok_or_else(|| "falta o caminho de saída".to_string())?,
    ))
}
