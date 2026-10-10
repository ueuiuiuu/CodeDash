import re

with open("main.ts", "r", encoding="utf-8") as f:
    content = f.read()

# 1. Add clickAtCoords helper before getOrCreateBrowserView
helper = '''
async function clickAtCoords(bv: BrowserView, x: number, y: number): Promise<any> {
  return bv.webContents.executeJavaScript(
    "(function() {"
    + "const el = document.elementFromPoint(" + Math.round(x) + "," + Math.round(y) + ");"
    + "if (!el) return { success: false, error: 'No element at (' + " + Math.round(x) + " + ',' + " + Math.round(y) + " + ')' };"
    + "const tag = el.tagName.toLowerCase();"
    + "const text = (el.textContent || '').trim().slice(0, 80);"
    + "el.dispatchEvent(new MouseEvent('click', { clientX: " + Math.round(x) + ", clientY: " + Math.round(y) + ", bubbles: true, cancelable: true, view: window }));"
    + "return { success: true, clicked: tag + (text ? ': \"' + text + '\"' : '') + ' at (' + " + Math.round(x) + " + ',' + " + Math.round(y) + " + ')' };"
    + "})()"
  );
}

function getOrCreateBrowserView'''
content = content.replace("function getOrCreateBrowserView", helper + "function getOrCreateBrowserView")

# 2. Add browser/screenshot handler before browser/hide
screenshot_handler = '''
  // browser/screenshot — 截取当前页面
  bridge.onHostRequest("browser/screenshot", async (_params: any) => {
    const bv = getOrCreateBrowserView();
    try {
      const image = await bv.webContents.capturePage();
      const buf = image.toPNG();
      const base64 = buf.toString("base64");
      const size = Math.round(base64.length * 0.75);
      return { success: true, image: base64, format: "png", size };
    } catch (err: any) {
      return { success: false, error: "Screenshot failed: " + (err.message || String(err)) };
    }
  });

  // browser/hide'''
content = content.replace("  // browser/hide", screenshot_handler + "  // browser/hide")

with open("main.ts", "w", encoding="utf-8") as f:
    f.write(content)
print("DONE")