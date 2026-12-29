//! Outbound callbacks are addressed to the activity that owns the native session.
use jni::{
    JNIEnv, JavaVM,
    objects::{GlobalRef, JByteArray, JObject, JValue},
};
use std::{
    io,
    path::Path,
    sync::{Arc, Mutex, Weak},
};
use zeroize::Zeroizing;

pub struct Peer {
    vm: JavaVM,
    activity: GlobalRef,
}
static CURRENT: Mutex<Option<Weak<Peer>>> = Mutex::new(None);

impl Peer {
    pub fn new(env: &mut JNIEnv, obj: JObject) -> jni::errors::Result<Arc<Self>> {
        let peer = Arc::new(Self {
            vm: env.get_java_vm()?,
            activity: env.new_global_ref(obj)?,
        });
        *CURRENT.lock().unwrap() = Some(Arc::downgrade(&peer));
        Ok(peer)
    }
    pub fn wake(&self) {
        if let Ok(mut env) = self.vm.attach_current_thread() {
            let result = env.call_method(&self.activity, "wake", "()V", &[]);
            if result.is_err() {
                let _ = env.exception_clear();
            }
        }
    }
}
fn with_peer<T>(
    invoke: impl FnOnce(&mut JNIEnv, &JObject) -> jni::errors::Result<T>,
) -> io::Result<T> {
    let peer = CURRENT
        .lock()
        .ok()
        .and_then(|p| p.as_ref().and_then(Weak::upgrade))
        .ok_or(io::ErrorKind::NotConnected)?;
    let mut env = peer
        .vm
        .attach_current_thread()
        .map_err(|_| io::ErrorKind::Other)?;
    let value = env.with_local_frame(12, |env| invoke(env, peer.activity.as_obj()));
    if value.is_err() {
        let _ = env.exception_clear();
    }
    value.map_err(|_| io::ErrorKind::Other.into())
}
pub fn read(label: &str) -> io::Result<Zeroizing<Vec<u8>>> {
    with_peer(|env, obj| {
        let name = env.new_string(label)?;
        let response = env
            .call_method(
                obj,
                "readSecret",
                "(Ljava/lang/String;)[B",
                &[JValue::Object(&name)],
            )?
            .l()?;
        if response.is_null() {
            return Err(jni::errors::Error::NullPtr("key unavailable"));
        }
        let array = JByteArray::from(response);
        let bytes = Zeroizing::new(env.convert_byte_array(&array)?);
        env.set_byte_array_region(&array, 0, &vec![0; bytes.len()])?;
        Ok(bytes)
    })
}
pub fn write(label: &str, data: &[u8]) -> io::Result<()> {
    let ok = with_peer(|env, obj| {
        let name = env.new_string(label)?;
        let array = env.byte_array_from_slice(data)?;
        env.call_method(
            obj,
            "writeSecret",
            "(Ljava/lang/String;[B)Z",
            &[JValue::Object(&name), JValue::Object(&array)],
        )?
        .z()
    })?;
    if ok {
        Ok(())
    } else {
        Err(io::ErrorKind::PermissionDenied.into())
    }
}
pub fn load(_: &Path) -> io::Result<Zeroizing<Vec<u8>>> {
    read("assistant")
}
pub fn save(_: &Path, data: &[u8]) -> io::Result<()> {
    write("assistant", data)
}
pub fn clear(_: &Path) -> io::Result<()> {
    write("assistant", &[])
}
