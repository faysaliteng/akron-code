pub mod math;

/// Adds.
///
/// ```
/// assert_eq!(rsproj::add(1, 1), 2);
/// ```
pub fn add(a: i32, b: i32) -> i32 { a + b }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_works() {
        assert_eq!(add(2, 2), 4);
    }

    #[test]
    fn it_fails() {
        assert_eq!(add(2, 2), 5);
    }

    #[test]
    #[ignore]
    fn ignored_one() {}
}
