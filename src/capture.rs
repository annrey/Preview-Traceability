use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use super::NodeKind;

const MAX_DIMENSION: u32 = 4096;
const MAX_ENCODED_BYTES: usize = 1024 * 1024;
const MAX_HOTSPOTS: usize = 1000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Capture {
    png_base64: String,
    width: u32,
    height: u32,
    hotspots: Vec<Hotspot>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Hotspot {
    node_id: String,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

impl Capture {
    pub(super) fn validate(&self, nodes: &HashMap<&str, &NodeKind>) -> Result<(), String> {
        if !(1..=MAX_DIMENSION).contains(&self.width) || !(1..=MAX_DIMENSION).contains(&self.height)
        {
            return Err("dimensions must be integers from 1 to 4096".into());
        }
        if self.png_base64.len() > MAX_ENCODED_BYTES {
            return Err("pngBase64 exceeds 1 MiB encoded".into());
        }
        if png_dimensions(self.png_base64.as_bytes())? != (self.width, self.height) {
            return Err("declared dimensions do not match PNG IHDR".into());
        }
        if self.hotspots.len() > MAX_HOTSPOTS {
            return Err("at most 1000 hotspots are allowed".into());
        }

        let mut ids = HashSet::new();
        for hotspot in &self.hotspots {
            let id = hotspot.node_id.as_str();
            if !matches!(nodes.get(id), Some(NodeKind::Target)) {
                return Err(format!("hotspot must reference a target node: {id}"));
            }
            if !ids.insert(id) {
                return Err(format!("duplicate hotspot node ID: {id}"));
            }
            let fits = |start: u32, size: u32, max| {
                size != 0 && start.checked_add(size).is_some_and(|end| end <= max)
            };
            if !fits(hotspot.x, hotspot.width, self.width)
                || !fits(hotspot.y, hotspot.height, self.height)
            {
                return Err(format!(
                    "hotspot rectangle must fit inside the capture: {id}"
                ));
            }
        }
        Ok(())
    }
}

fn base64_value(byte: u8) -> Option<u8> {
    Some(match byte {
        b'A'..=b'Z' => byte - b'A',
        b'a'..=b'z' => byte - b'a' + 26,
        b'0'..=b'9' => byte - b'0' + 52,
        b'+' => 62,
        b'/' => 63,
        _ => return None,
    })
}

// Decode only the dimension-bearing prefix, not image pixels or the full stream.
fn png_dimensions(input: &[u8]) -> Result<(u32, u32), &'static str> {
    let invalid = "pngBase64 must be canonical padded Base64 without a URL or whitespace";
    if input.len() < 44 || !input.len().is_multiple_of(4) {
        return Err(invalid);
    }
    let padding = input.iter().rev().take_while(|&&b| b == b'=').count();
    let core = &input[..input.len() - padding];
    if padding > 2 || !core.iter().all(|&b| base64_value(b).is_some()) {
        return Err(invalid);
    }
    if padding > 0 {
        let mask = if padding == 2 { 15 } else { 3 };
        if core
            .last()
            .and_then(|&b| base64_value(b))
            .is_none_or(|value| value & mask != 0)
        {
            return Err(invalid);
        }
    }
    if core.len() < 44 {
        return Err("pngBase64 does not contain a complete PNG IHDR");
    }

    let mut header = [0u8; 24];
    for (encoded, decoded) in core[..32]
        .as_chunks::<4>()
        .0
        .iter()
        .zip(header.as_chunks_mut::<3>().0.iter_mut())
    {
        let [a, b, c, d] = [encoded[0], encoded[1], encoded[2], encoded[3]]
            .map(|byte| base64_value(byte).unwrap_or_default());
        decoded.copy_from_slice(&[(a << 2) | (b >> 4), (b << 4) | (c >> 2), (c << 6) | d]);
    }
    if &header[..16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR" {
        return Err("pngBase64 does not start with a PNG signature and IHDR");
    }
    let read = |start| {
        u32::from_be_bytes([
            header[start],
            header[start + 1],
            header[start + 2],
            header[start + 3],
        ])
    };
    Ok((read(16), read(20)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";

    fn capture() -> Value {
        json!({
            "pngBase64": PNG,
            "width": 1,
            "height": 1,
            "hotspots": [{"nodeId":"target:visible","x":0,"y":0,"width":1,"height":1}],
        })
    }

    fn validate_capture(value: Value) -> Result<(), String> {
        let bundle = json!({"schemaVersion":1,"versions":[{
            "id":"v1","label":"Capture", "edges":[],
            "nodes":[{"id":"target:visible","label":"Visible","kind":"target"},
                     {"id":"service:logic","label":"Logic","kind":"service"}],
            "capture": value,
        }]});
        super::super::validate(&serde_json::to_vec(&bundle).unwrap()).map(|_| ())
    }

    #[test]
    fn validates_signature_ihdr_dimensions_and_encoded_limit() {
        validate_capture(capture()).unwrap();

        for (field, value, message) in [
            (
                "/pngBase64",
                json!(format!("data:image/png;base64,{PNG}")),
                "Base64",
            ),
            ("/pngBase64", json!("A".repeat(48)), "PNG signature"),
            (
                "/pngBase64",
                json!("A".repeat(MAX_ENCODED_BYTES + 1)),
                "1 MiB",
            ),
            ("/pngBase64", json!(PNG.replace("II=", "IJ=")), "Base64"),
            ("/width", json!(2), "IHDR"),
            ("/height", json!(4097), "4096"),
            ("/height", json!(0), "4096"),
        ] {
            let mut fixture = capture();
            *fixture.pointer_mut(field).unwrap() = value;
            assert!(
                validate_capture(fixture).unwrap_err().contains(message),
                "{field}"
            );
        }
        let mut fractional = capture();
        fractional["height"] = json!(1.5);
        assert!(validate_capture(fractional).is_err());
    }

    #[test]
    fn validates_unique_target_hotspots_and_bounds_without_overflow() {
        for (field, value, message) in [
            ("/hotspots/0/x", json!(u32::MAX), "fit inside"),
            ("/hotspots/0/y", json!(1), "fit inside"),
            ("/hotspots/0/width", json!(0), "fit inside"),
            ("/hotspots/0/nodeId", json!("missing:target"), "target node"),
            ("/hotspots/0/nodeId", json!("service:logic"), "target node"),
        ] {
            let mut fixture = capture();
            *fixture.pointer_mut(field).unwrap() = value;
            assert!(
                validate_capture(fixture).unwrap_err().contains(message),
                "{field}"
            );
        }
        let mut fixture = capture();
        let hotspot = fixture["hotspots"][0].clone();
        fixture["hotspots"] = json!([hotspot, hotspot]);
        assert!(validate_capture(fixture.clone())
            .unwrap_err()
            .contains("duplicate"));
        fixture["hotspots"] = json!(vec![hotspot; 1001]);
        assert!(validate_capture(fixture).unwrap_err().contains("1000"));
    }
}
