import re

with open("main.ts", "r", encoding="utf-8") as f:
    content = f.read()

# Find the click handler section
old_start = content.find('  // browser/click')
old_end = content.find('  // browser/type')
if old_start == -1 or old_end == -1:
    print("NOT FOUND")
    exit(1)

# Find end of click handler (last }); before browser/type)
end_marker = content.rfind('  });', old_start, old_end)

new_handler = '''  // browser/click — 点击元素（支持 coords/ref/text/selector）
  bridge.onHostRequest("browser/click", async (params: any) => {
    const { selector, text, ref, coords } = params;
    const bv = getOrCreateBrowserView();

    // 优先级: coords > ref > text > selector
    if (coords && typeof coords.x === "number" && typeof coords.y === "number") {
      const r = await clickAtCoords(bv, coords.x, coords.y);
      return r;
    }
    if (ref !== undefined && ref !== null) {
      const cached = _browserRefCache.get(Number(ref));
      if (!cached) {
        return { success: false, error: "Ref not found: " + String(ref) + ". Run BrowserSnapshot first." };
      }
      const r = await clickAtCoords(bv, cached.x, cached.y);
      return { success: true, clicked: (r as any).clicked + " [e" + ref + "]" };
    }
    if (text) {
      const escapedText = String(text).replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"');
      const result = await bv.webContents.executeJavaScript(
        "(function() {"
        + "const search = \"" + escapedText + "\";"
        + "const xpath = '//*[normalize-space(text())=\"' + search + '\"] | //*[contains(text(), \"' + search + '\")]';"
        + "const results = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);"
        + "var best = null, bestDepth = -1;"
        + "for (var i = 0; i < results.snapshotLength; i++) {"
        + "var el = results.snapshotItem(i);"
        + "if (!el || el.offsetParent === null) continue;"
        + "var depth = el.querySelectorAll('*').length;"
        + "if (depth > bestDepth) { best = el; bestDepth = depth; }"
        + "}"
        + "if (!best) return { success: false, error: 'No visible element with text: ' + search };"
        + "best.scrollIntoView({ behavior: 'instant', block: 'center' });"
        + "best.click();"
        + "return { success: true, clicked: best.tagName.toLowerCase() + ': \"' + (best.textContent || '').trim().slice(0, 80) + '\"' };"
        + "})()"
      );
      return result;
    }
    if (!selector) throw new Error("One of coords, ref, text, or selector is required");

    const escapedSelector = selector.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"');
    const result = await bv.webContents.executeJavaScript(
      "(function() {"
      + "const el = document.querySelector(\"" + escapedSelector + "\");"
      + "if (!el) return { success: false, error: 'Element not found: " + escapedSelector + "' };"
      + "const tag = el.tagName.toLowerCase();"
      + "const txt = (el.textContent || '').trim().slice(0, 100);"
      + "el.scrollIntoView({ behavior: 'instant', block: 'center' });"
      + "el.click();"
      + "return { success: true, clicked: tag + (txt ? ': \"' + txt + '\"' : '') };"
      + "})()"
    );
    return result;
  });'''

content = content[:old_start] + new_handler + "\n" + content[end_marker + 5:]
with open("main.ts", "w", encoding="utf-8") as f:
    f.write(content)
print("DONE")