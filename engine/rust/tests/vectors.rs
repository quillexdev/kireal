//! The canonical reports of docs/04 section 11.
use kireal_engine::keccak::{keccak256, write_hex};
use kireal_engine::report::run;
use std::fs::{read, read_to_string};

#[test]
fn canonical_reports_match_byte_for_byte() {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../vectors");
    let hashes = read_to_string(format!("{folder}/hashes.json")).unwrap();
    for name in ["S1", "S2", "S3", "S4", "S5", "S6", "S7"] {
        let result = run(&read(format!("{folder}/{name}.snapshot")).unwrap()).unwrap();
        let expected = read_to_string(format!("{folder}/{name}.result")).unwrap();
        assert_eq!(String::from_utf8(result.clone()).unwrap(), expected, "{name}");
        let mut hash = Vec::new();
        write_hex(&keccak256(&result), &mut hash);
        let entry = format!("\"{name}\": \"{}\"", String::from_utf8(hash).unwrap());
        assert!(hashes.contains(&entry), "{entry}");
    }
}
