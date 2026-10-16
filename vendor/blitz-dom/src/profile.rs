//! Rendrix scoped instrumentation. No stdout output or process-global metrics.
use std::{
    cell::RefCell,
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Instant,
};

pub type Timings = BTreeMap<&'static str, f64>;
#[derive(Clone, Default)]
pub struct Profile(Arc<Mutex<Timings>>);
thread_local! {
    static ACTIVE: RefCell<Option<Profile>> = const { RefCell::new(None) };
}
impl Profile {
    pub fn enter(&self) -> Guard {
        Guard(
            ACTIVE.with(|slot| slot.replace(Some(self.clone()))),
            Default::default(),
        )
    }
    pub fn timings(&self) -> Timings {
        self.0.lock().unwrap().clone()
    }
}
pub struct Guard(Option<Profile>, std::marker::PhantomData<std::rc::Rc<()>>);
impl Drop for Guard {
    fn drop(&mut self) {
        ACTIVE.with(|slot| slot.replace(self.0.take()));
    }
}
pub struct Span(Option<(Profile, &'static str, Instant)>);
impl Span {
    pub fn new(name: &'static str) -> Self {
        Self(
            ACTIVE
                .with(|slot| slot.borrow().clone())
                .map(|profile| (profile, name, Instant::now())),
        )
    }
}
impl Drop for Span {
    fn drop(&mut self) {
        if let Some((profile, name, start)) = &self.0 {
            *profile.0.lock().unwrap().entry(name).or_default() +=
                start.elapsed().as_secs_f64() * 1000.0;
        }
    }
}
