// SPDX-License-Identifier: GPL-3.0-or-later
//! A console or pipe can close while the launcher is running. A failed diagnostic must never abort it.

macro_rules! diagnostic {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr().lock(), $($arg)*);
    }};
}
