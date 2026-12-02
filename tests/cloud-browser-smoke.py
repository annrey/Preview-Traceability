"""Browser smoke for the bundled synthetic assembly demo only."""

import hashlib
import json
import os
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright, expect

base = os.getenv("TB_URL", "http://127.0.0.1:4173")
assert urlparse(base).hostname in {"127.0.0.1", "localhost", "::1"}, (
    "Use a loopback demo URL"
)
with sync_playwright() as p:
    b = p.chromium.launch(
        executable_path=os.getenv("TB_CHROMIUM"),
        args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    )
    page = b.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    bundle = page.request.get(base + "/api/bundle")
    assert bundle.ok and bundle.headers["x-preview-mode"] == "assembly-demo"
    digest = hashlib.sha256(bundle.body()).hexdigest()
    page.goto(base, wait_until="networkidle", timeout=90000)

    def btn(name):
        return page.get_by_role("button", name=name, exact=True)

    def anchor(snapshot):
        if not page.get_by_role("tab", name="Finding", exact=True).is_visible():
            page.locator("#toggle-inspector").click()
        page.get_by_role("tab", name="Finding", exact=True).click()
        expect(page.locator(".finding-anchor code")).to_have_text(
            snapshot + " / target:cta"
        )

    def close_details():
        if page.get_by_role("button", name="Close details panel").is_visible():
            page.get_by_role("button", name="Close details panel").click()

    btn("Prototype").click()
    page.locator("#run-assembly").click()
    expect(page.locator("#runtime-observations")).to_contain_text(
        "Rejected: overlaps the core"
    )
    expect(page.locator("#runtime-observations")).to_contain_text("Candidate B: Placed")
    page.locator('#targets [data-node="target:cta"]').click()
    btn("3D").click()
    if not page.locator('#targets [data-node="target:cta"]').is_visible():
        btn("Nodes").click()
    page.locator('#targets [data-node="target:cta"]').click()
    if page.get_by_role("button", name="Close nodes panel").is_visible():
        page.get_by_role("button", name="Close nodes panel").click()
    anchor("v2")
    close_details()
    assert page.locator("#viewer canvas").count() > 0, "No actual 3D canvas"
    btn("2D").click()
    anchor("v2")
    close_details()
    page.get_by_label("Select snapshot").select_option("v1")
    anchor("v1")
    expect(page.locator(".finding-anchor strong")).to_have_text("Start Assembly")
    page.get_by_label("Select snapshot").select_option("v2")
    anchor("v2")
    for field, value in {
        "title": "Synthetic assembly handoff",
        "reproduction": "Run the bundled assembly demo and select the assembly control.",
        "expected": "The control stays selected when switching views.",
        "actual": "The exported anchor resolves to the same control.",
    }.items():
        page.locator('#finding-editor [name="' + field + '"]').fill(value)
    run = page.locator('#finding-editor select[name="run"]')
    expect(run).to_be_visible()
    run.select_option(index=1)
    link = page.get_by_label("Viewpoint link").input_value()
    with page.expect_download() as received:
        btn("Download finding JSON").click()
    data = json.loads(Path(received.value.path()).read_text())
    assert (
        data["anchor"]["objectId"] == "target:cta"
        and data["anchor"]["snapshotId"] == "v2"
    )
    assert data["anchor"]["bundleSha256"] == digest
    assert data["runReceipt"]["runId"] == data["anchor"]["runId"]
    page2 = b.new_page()
    page2.goto(link, wait_until="networkidle")
    if not page2.get_by_role("tab", name="Finding").is_visible():
        page2.locator("#toggle-inspector").click()
    page2.get_by_role("tab", name="Finding").click()
    expect(page2.locator(".finding-anchor code")).to_have_text("v2 / target:cta")
    assert not errors, errors
    print(
        json.dumps(
            {
                "syntheticOutcome": "A rejected; B placed",
                "threeToTwoAnchor": "v2/target:cta",
                "oldLabel": "Start Assembly",
                "exportDigestMatched": True,
                "viewpointReopened": True,
                "runReceiptAttached": bool(data.get("runReceipt")),
                "pageErrors": len(errors),
            }
        )
    )
