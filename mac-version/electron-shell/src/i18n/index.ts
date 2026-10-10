import { useState, useEffect } from "react";

/**
 * i18n — 轻量级国际化核心
 *
 * 用法:
 *   import { t, useT, setLocale, initLocale, registerPack } from "../i18n";
 *   t("settings.scope.off")            → "关闭" / "Off"
 *   t("skills.scanned", { n: 5 })      → "已扫描到 5 个 Skill 文件夹"
 *   useT()                              → React hook, 返回 t 函数
 *   setLocale("en-US")                  → 切换语言
 */

export interface LangPack {
  locale: string;
  label: string;
  messages: Record<string, string | ((params?: Record<string, any>) => string)>;
}

const packs = new Map<string, LangPack>();
let currentLocale = "zh-CN";

// ---- 注册语言包 ----

export function registerPack(pack: LangPack) {
  packs.set(pack.locale, pack);
}

// ---- 获取当前语言包 ----

export function getCurrentLocale(): string {
  return currentLocale;
}

// ---- 匹配器：key → 当前语言的翻译文本 ----

export function t(key: string, params?: Record<string, any>): string {
  const pack = packs.get(currentLocale);
  if (!pack) return key;

  const msg = pack.messages[key];
  if (msg == null) return key;

  if (typeof msg === "function") return msg(params);

  if (params) {
    let result: string = msg;
    for (const [k, v] of Object.entries(params)) {
      result = result.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
    return result;
  }

  return msg;
}

// ---- React Hook ----

export function useT(): typeof t {
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    const handler = () => forceUpdate((c) => c + 1);
    window.addEventListener("localechange", handler);
    return () => window.removeEventListener("localechange", handler);
  }, []);

  return t;
}

// ---- 切换语言 ----

export function setLocale(locale: string) {
  if (!packs.has(locale)) return;
  currentLocale = locale;
  document.documentElement.lang = locale;
  localStorage.setItem("udash_locale", locale);
  window.dispatchEvent(new CustomEvent("localechange"));
}

// ---- 初始化 ----

export function initLocale() {
  const saved = localStorage.getItem("udash_locale");
  if (saved && packs.has(saved)) {
    currentLocale = saved;
    document.documentElement.lang = saved;
  }
}

