pub fn mul(a: i32, b: i32) -> i32 { a * b }

#[cfg(test)]
mod tests {
    #[test]
    fn mul_bad() {
        assert_eq!(super::mul(2, 3), 7, "mul broke");
    }
}
