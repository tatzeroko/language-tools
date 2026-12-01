// Ceiling measurement: tokenise + case-insensitive symbol interning, the hot part of facts.ts.
// rustc -C opt-level=3 -C target-cpu=native lex.rs && ./lex <list-of-files>
use std::{collections::HashMap, fs, time::Instant, env};
fn scan(b: &[u8], pool: &mut HashMap<Vec<u8>, u32>, out: &mut Vec<u32>) -> usize {
    let (mut i, n, mut toks) = (0, b.len(), 0usize); let id = |c: u8| c.is_ascii_alphanumeric() || c == b'_' || c == b'$';
    let mut low: Vec<u8> = Vec::new(); out.clear();
    while i < n { let c = b[i];
        if c <= 32 { i += 1; continue }
        if c.is_ascii_alphabetic() || c == b'_' || c == b'$' { let s = i; while i < n && id(b[i]) { i += 1 }
            low.clear(); low.extend(b[s..i].iter().map(|x| x.to_ascii_lowercase()));
            let k = match pool.get(&low) { Some(v) => *v, None => { let v = pool.len() as u32; pool.insert(low.clone(), v); v } };
            out.push(k); toks += 1; continue }
        if c == b'/' && i + 1 < n && b[i+1] == b'/' { while i < n && b[i] != b'\n' { i += 1 } continue }
        if c == b'/' && i + 1 < n && b[i+1] == b'*' { i += 2; while i + 1 < n && !(b[i] == b'*' && b[i+1] == b'/') { i += 1 } i += 2; continue }
        if c == b'\'' { i += 1; while i < n && b[i] != b'\'' && b[i] != b'\n' { if b[i] == b'\\' { i += 1 } i += 1 } i += 1; toks += 1; continue }
        i += 1; toks += 1;
    } out.sort_unstable(); out.dedup(); toks }
fn main() { let list = fs::read_to_string(env::args().nth(1).unwrap()).unwrap();
    let files: Vec<Vec<u8>> = list.lines().map(|f| fs::read(f).unwrap()).collect();
    for _ in 0..3 { let t = Instant::now(); let mut pool = HashMap::new(); let mut out = Vec::new(); let mut k = 0;
        for f in &files { k += scan(f, &mut pool, &mut out) } println!("rust lex+intern 1 thread: {:?} tokens {} symbols {}", t.elapsed(), k, pool.len()) } }
