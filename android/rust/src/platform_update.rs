use sha2::{Digest, Sha256};
use std::{
    io::{self, Write},
    path::PathBuf,
};

pub const ASSET: Option<&str> = Some("Vela-android.apk");

#[derive(Debug)]
pub struct Prepared {
    pub tag: String,
    pub hash: String,
    pub file: tempfile::NamedTempFile,
}

pub fn stage(cache: PathBuf, tag: &str, bytes: Vec<u8>) -> io::Result<Prepared> {
    let updates = cache.join("vela-updates");
    std::fs::create_dir_all(&updates)?;
    let mut file = tempfile::NamedTempFile::new_in(updates)?;
    file.write_all(&bytes)?;
    file.as_file().sync_all()?;
    Ok(Prepared {
        tag: tag.into(),
        hash: format!("{:x}", Sha256::digest(&bytes)),
        file,
    })
}

impl Prepared {
    pub fn accept(self) -> io::Result<(String, String)> {
        let dest = self.file.path().with_file_name("Vela.apk");
        self.file.persist(dest)?;
        Ok((self.tag, self.hash))
    }
}
