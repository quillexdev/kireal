//! `kireal_engine` reads a `kireal-snapshot,1` file from standard input and writes the `kireal-result,1` file to
//! standard output. `kireal_engine math` runs single formulas instead, one for each line. It opens no file and no
//! connection, and it never asks for the time.
use kireal_engine::calls::run_calls;
use kireal_engine::report::run;
use std::io::{Read, Write, stderr, stdin, stdout};
use std::process::ExitCode;

/// No valid snapshot comes near this size.
const LIMIT: u64 = 32 << 20;
/// Exit codes for problems that have nothing to do with the file's content, as in sysexits.h.
const WRONG_USE: u8 = 64;
const NO_INPUT: u8 = 66;
const NO_OUTPUT: u8 = 74;

/// Says why the program ends, on standard error. Standard output stays empty.
fn stop(why: &str, code: u8) -> ExitCode {
    // If even this fails, the exit code still tells.
    let _ = writeln!(stderr(), "{why}");
    ExitCode::from(code)
}

fn main() -> ExitCode {
    let mut arguments = std::env::args().skip(1);
    let single = match (arguments.next().as_deref(), arguments.next()) {
        (None, _) => false,
        (Some("math"), None) => true,
        _ => {
            return stop(
                "Usage: kireal_engine < snapshot    or    kireal_engine math < calls",
                WRONG_USE,
            );
        }
    };
    let mut input = Vec::new();
    match stdin().lock().take(LIMIT + 1).read_to_end(&mut input) {
        Ok(size) if size as u64 <= LIMIT => {}
        Ok(_) => return stop("The input is larger than 32 MiB", NO_INPUT),
        Err(_) => return stop("The input can't be read", NO_INPUT),
    }
    let output = if single {
        run_calls(&input)
    } else {
        match run(&input) {
            Ok(result) => result,
            Err(failure) => return stop(failure.code(), failure.exit()),
        }
    };
    // `write_all` goes on after a partial write.
    let mut out = stdout().lock();
    if out.write_all(&output).is_err() || out.flush().is_err() {
        return stop("The output can't be written", NO_OUTPUT);
    }
    ExitCode::SUCCESS
}
