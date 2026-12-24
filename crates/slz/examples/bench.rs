//! Benchmark reproduzível do `.slz` sobre um arquivo qualquer.
//!
//! Uso: cargo run --release --example bench -- <arquivo> [level]
//! Imprime tamanho, taxa, tempos medianos de 5 execuções e confere o
//! round-trip por SHA-256. É o comando que gera os números do README.

use std::time::Instant;

fn median(mut values: Vec<f64>) -> f64 {
    values.sort_by(|a, b| a.partial_cmp(b).unwrap());
    values[values.len() / 2]
}

fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("uso: bench <arquivo> [level]");
    let level: i32 = std::env::args()
        .nth(2)
        .map(|v| v.parse().expect("level deve ser inteiro"))
        .unwrap_or(slz::DEFAULT_LEVEL);
    let data = std::fs::read(&path).expect("lendo corpus");
    let options = slz::CompressOptions {
        level,
        ..Default::default()
    };

    let mut compress_secs = Vec::new();
    let mut packed = Vec::new();
    for _ in 0..5 {
        let start = Instant::now();
        packed = slz::compress(&data, &options).expect("compress");
        compress_secs.push(start.elapsed().as_secs_f64());
    }
    let mut decompress_secs = Vec::new();
    let mut restored = Vec::new();
    for _ in 0..5 {
        let start = Instant::now();
        restored = slz::decompress(&packed, None).expect("decompress");
        decompress_secs.push(start.elapsed().as_secs_f64());
    }

    let round_trip_ok = restored == data && slz::sha256(&restored) == slz::sha256(&data);
    let mb = data.len() as f64 / 1_000_000.0;
    println!("corpus={path}");
    println!("original_bytes={}", data.len());
    println!("slz_bytes={}", packed.len());
    println!("taxa={:.2}x", data.len() as f64 / packed.len() as f64);
    println!("level={level}");
    println!("compress_mb_s={:.1}", mb / median(compress_secs));
    println!("decompress_mb_s={:.1}", mb / median(decompress_secs));
    println!(
        "round_trip_sha256={}",
        if round_trip_ok { "OK" } else { "FALHOU" }
    );
    assert!(round_trip_ok);
}
