//! Threads for asynchronous calls: started when needed, at most `MAX`, gone after half a minute without work.

use std::collections::VecDeque;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

type Job = Box<dyn FnOnce() + Send>;
const MAX: usize = 16;

struct State {
    jobs: VecDeque<Job>,
    threads: usize,
    idle: usize,
}
static STATE: Mutex<State> = Mutex::new(State { jobs: VecDeque::new(), threads: 0, idle: 0 });
static WAKE: Condvar = Condvar::new();

pub fn run(job: impl FnOnce() + Send + 'static) {
    let mut s = STATE.lock().unwrap();
    s.jobs.push_back(Box::new(job));
    if s.idle < s.jobs.len() && s.threads < MAX && std::thread::Builder::new().name("akron-native".into()).spawn(work).is_ok() {
        s.threads += 1;
    }
    drop(s);
    WAKE.notify_one();
}

fn work() {
    let mut s = STATE.lock().unwrap();
    loop {
        if let Some(job) = s.jobs.pop_front() {
            drop(s);
            job(); // call() has caught every panic
            s = STATE.lock().unwrap();
            continue;
        }
        s.idle += 1;
        let (back, wait) = WAKE.wait_timeout(s, Duration::from_secs(30)).unwrap();
        s = back;
        s.idle -= 1;
        if wait.timed_out() && s.jobs.is_empty() {
            s.threads -= 1;
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;
    use std::time::Duration;

    /// More jobs than threads, each waiting for nothing: all of them run.
    #[test]
    fn runs_every_job() {
        let (tx, rx) = mpsc::channel();
        for n in 0..200 {
            let tx = tx.clone();
            super::run(move || tx.send(n).unwrap());
        }
        let mut got: Vec<i32> = (0..200).map(|_| rx.recv_timeout(Duration::from_secs(5)).unwrap()).collect();
        got.sort();
        assert_eq!(got, (0..200).collect::<Vec<_>>());
    }
}
