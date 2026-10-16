//! Export-owned resources for synchronous native rendering. No global cache.
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use style::{shared_lock::SharedRwLock, stylesheets::DocumentStyleSheet};

type Decoded = (u32, u32, Arc<Vec<u8>>);
struct ImageEntry {
    encoded: Vec<u8>,
    decoded: Decoded,
    raster: crate::node::RasterImageData,
}
/// One immutable UA stylesheet and a bounded, content-keyed image LRU.
pub struct Resources {
    pub(crate) guard: SharedRwLock,
    pub(crate) ua: Mutex<Option<(String, DocumentStyleSheet)>>,
    images: Mutex<Vec<ImageEntry>>,
    limit: usize,
    hits: AtomicU64,
    misses: AtomicU64,
}
impl Resources {
    pub fn new(image_bytes: usize) -> Self {
        Self {
            guard: SharedRwLock::new(),
            ua: Mutex::new(None),
            images: Mutex::new(Vec::new()),
            limit: image_bytes,
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
        }
    }
    pub fn image_bytes(&self) -> usize {
        self.images
            .lock()
            .unwrap()
            .iter()
            .map(|e| e.encoded.len() + e.decoded.2.len())
            .sum()
    }
    pub fn image_stats(&self) -> (usize, u64, u64) {
        (
            self.images.lock().unwrap().len(),
            self.hits.load(Ordering::Relaxed),
            self.misses.load(Ordering::Relaxed),
        )
    }
    /// Preserve the blob identity so downstream premultiplication/upload caches
    /// see a cache hit too. Exact Arc identity also handles eviction before delivery.
    pub(crate) fn raster(
        &self,
        width: u32,
        height: u32,
        data: Arc<Vec<u8>>,
    ) -> crate::node::RasterImageData {
        let images = self.images.lock().unwrap();
        if let Some(entry) = images.iter().find(|entry| {
            entry.decoded.0 == width
                && entry.decoded.1 == height
                && Arc::ptr_eq(&entry.decoded.2, &data)
        }) {
            return entry.raster.clone();
        }
        crate::node::RasterImageData::new(width, height, data)
    }
    pub(crate) fn image(&self, encoded: &[u8]) -> Option<Decoded> {
        let mut images = self.images.lock().unwrap();
        let Some(index) = images.iter().position(|e| e.encoded == encoded) else {
            self.misses.fetch_add(1, Ordering::Relaxed);
            return None;
        };
        self.hits.fetch_add(1, Ordering::Relaxed);
        let entry = images.remove(index);
        let result = entry.decoded.clone();
        images.push(entry);
        Some(result)
    }
    pub(crate) fn insert(&self, encoded: &[u8], decoded: Decoded) {
        let cost = encoded.len().saturating_add(decoded.2.len());
        if cost > self.limit {
            return;
        }
        let mut images = self.images.lock().unwrap();
        images.retain(|e| e.encoded != encoded);
        let mut used: usize = images
            .iter()
            .map(|e| e.encoded.len() + e.decoded.2.len())
            .sum();
        while used + cost > self.limit || images.len() >= 128 {
            let entry = images.remove(0);
            used -= entry.encoded.len() + entry.decoded.2.len();
        }
        images.push(ImageEntry {
            encoded: encoded.to_vec(),
            raster: crate::node::RasterImageData::new(decoded.0, decoded.1, decoded.2.clone()),
            decoded,
        });
    }
}

thread_local! {
    static ACTIVE: std::cell::RefCell<Option<Scope>> = const { std::cell::RefCell::new(None) };
}
#[derive(Clone)]
struct Scope {
    resources: Arc<Resources>,
    errors: Arc<Mutex<Vec<String>>>,
}
/// Scoped to synchronous resource delivery on the current thread; guards cannot migrate.
pub struct Guard(
    Option<Scope>,
    Arc<Mutex<Vec<String>>>,
    std::marker::PhantomData<std::rc::Rc<()>>,
);
pub fn enter(resources: Arc<Resources>) -> Guard {
    let errors = Arc::new(Mutex::new(Vec::new()));
    let scope = Scope {
        resources,
        errors: errors.clone(),
    };
    Guard(
        ACTIVE.with(|slot| slot.replace(Some(scope))),
        errors,
        Default::default(),
    )
}
impl Guard {
    pub fn errors(&self) -> Vec<String> {
        self.1.lock().unwrap().clone()
    }
}
pub(crate) fn current() -> Option<Arc<Resources>> {
    ACTIVE.with(|slot| slot.borrow().as_ref().map(|s| s.resources.clone()))
}
pub(crate) fn error(message: String) {
    ACTIVE.with(|slot| {
        if let Some(scope) = slot.borrow().as_ref() {
            scope.errors.lock().unwrap().push(message);
        }
    });
}
impl Drop for Guard {
    fn drop(&mut self) {
        ACTIVE.with(|slot| slot.replace(self.0.take()));
    }
}
