use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};

use crate::page::OpenRequest;

pub struct Instance {
    profile: PathBuf,
    _lock: File,
}

impl Instance {
    pub fn start(profile: &Path, request: OpenRequest) -> io::Result<Option<Self>> {
        fs::create_dir_all(profile)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(profile.join("noctis.lock"))?;
        match lock.try_lock() {
            Ok(()) => Ok(Some(Self {
                profile: profile.to_owned(),
                _lock: lock,
            })),
            Err(TryLockError::WouldBlock) => {
                // A request stays queued while the first process creates WebView2. Repeated
                // requests for the same window can share a marker.
                match File::create_new(request_path(profile, request)) {
                    Ok(_) => Ok(None),
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(None),
                    Err(error) => Err(error),
                }
            }
            Err(TryLockError::Error(error)) => Err(error),
        }
    }

    pub fn take(&self, request: OpenRequest) -> bool {
        // Removal claims the marker in one operation. A later launch can then queue another.
        fs::remove_file(request_path(&self.profile, request)).is_ok()
    }
}

fn request_path(profile: &Path, request: OpenRequest) -> PathBuf {
    profile.join(match request {
        OpenRequest::App => "noctis-open-app",
        OpenRequest::AppPrimary => "noctis-open-app-primary",
        OpenRequest::Glance => "noctis-open-glance",
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Barrier;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    #[test]
    fn simultaneous_launches_keep_one_owner_and_both_requests() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let profile =
            std::env::temp_dir().join(format!("noctis-instance-{}-{unique}", std::process::id()));
        let barrier = Barrier::new(2);
        let (app, glance) = std::thread::scope(|scope| {
            let app = scope.spawn(|| {
                barrier.wait();
                Instance::start(&profile, OpenRequest::AppPrimary).unwrap()
            });
            barrier.wait();
            let glance = Instance::start(&profile, OpenRequest::Glance).unwrap();
            (app.join().unwrap(), glance)
        });
        let (owner, pending) = match (app, glance) {
            (Some(owner), None) => (owner, OpenRequest::Glance),
            (None, Some(owner)) => (owner, OpenRequest::AppPrimary),
            _ => panic!("the profile must have one owner"),
        };
        assert!(owner.take(pending));
        assert!(!owner.take(pending));
        assert!(Instance::start(&profile, OpenRequest::App)
            .unwrap()
            .is_none());
        assert!(Instance::start(&profile, OpenRequest::AppPrimary)
            .unwrap()
            .is_none());
        assert!(Instance::start(&profile, OpenRequest::AppPrimary)
            .unwrap()
            .is_none());
        assert!(owner.take(OpenRequest::App));
        assert!(owner.take(OpenRequest::AppPrimary));
        assert!(!owner.take(OpenRequest::AppPrimary));
        drop(owner);
        assert!(Instance::start(&profile, OpenRequest::AppPrimary)
            .unwrap()
            .is_some());
        fs::remove_file(profile.join("noctis.lock")).unwrap();
        fs::remove_dir(profile).unwrap();
    }
}
