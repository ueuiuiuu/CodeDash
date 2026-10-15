/**
 * 桩运行时
 *
 * 自动生成的桩需要两个能力，写在这里避免在每个桩文件里重复实现：
 *
 *  1. `callable()`：可调用、且任意属性访问都还能拿到同类对象的代理。
 *     用于"反正不会真正跑起来"的普通导出（`showToast(...)`、`buildXxx(...)`）。
 *
 *  2. `hookResult()`：React hook 的返回值。
 *     这一项不能简单返回 undefined —— 调用方普遍写着
 *     `const { hasAccess } = useHasProjectAccess({...})`，对 undefined 解构会
 *     直接抛 TypeError，整棵组件树白屏，比缺功能严重得多。
 *     所以这里返回一个"任何属性都存在"的代理，并让布尔语义的键返回 false：
 *     权限与开关默认关闭，入口自然隐藏，也不会因为拿到真值而走进未移植的代码。
 */

const DENY_PREFIX = /^(is|has|can|should|are|was|will|enabled|disabled|loading|error)/i;

/**
 * 集合方法：返回空结果。
 * 桩要同时表现得"像空数组"，否则 `media.map(...)` / `cols.forEach(...)`
 * 之类调用会抛 "is not a function"。
 */
const COLLECTION_METHODS: Record<string, unknown> = {
  map: () => [],
  filter: () => [],
  slice: () => [],
  concat: () => [],
  flatMap: () => [],
  flat: () => [],
  reduce: () => undefined,
  forEach: () => undefined,
  some: () => false,
  every: () => true,
  find: () => undefined,
  findIndex: () => -1,
  includes: () => false,
  indexOf: () => -1,
  join: () => "",
  keys: () => [][Symbol.iterator](),
  values: () => [][Symbol.iterator](),
  entries: () => [][Symbol.iterator](),
};

/**
 * 空迭代器。
 *
 * 这一条是踩过坑加的：桩最初只是"可调用对象"，结果 `[...someStub]`、
 * `for (const x of someStub)`、`const [a, b] = someStub` 都会抛
 * "xx is not iterable" —— 而这在**模块加载期**就会炸掉整个面板，
 * 表现为白屏且错误信息只有一行 minified 的 "t is not iterable"，极难定位。
 * 让桩可迭代（产出 0 项）后，这类用法直接退化成"空集合"，语义也正确。
 */
function* emptyIterator(): Generator<never> {
  /* 刻意不产出任何元素 */
}

function makeProxy(booleanKeysDeny: boolean, path: string): any {
  const target = function stub() {
    return makeProxy(booleanKeysDeny, path);
  };
  Object.setPrototypeOf(target, null);
  Object.defineProperty(target, "name", { value: `stub:${path}`, configurable: true });

  return new Proxy(target, {
    get(_t, prop) {
      if (typeof prop === "symbol") {
        if (prop === Symbol.iterator) return emptyIterator;
        // 让隐式字符串转换得到空串，而不是 "[object Function]"
        if (prop === Symbol.toPrimitive) return () => "";
        return undefined;
      }
      if (prop === "then") return undefined; // 别被当成 thenable
      if (prop === "toString") return () => `[stub ${path}]`;
      if (prop === "valueOf") return () => 0;
      if (prop === "constructor") return undefined;
      // 集合的通用属性
      if (prop === "length" || prop === "size") return 0;
      if (prop in COLLECTION_METHODS) return COLLECTION_METHODS[prop];
      if (booleanKeysDeny && DENY_PREFIX.test(prop)) return false;
      return makeProxy(booleanKeysDeny, `${path}.${prop}`);
    },
    has() {
      return true;
    },
    apply() {
      return makeProxy(booleanKeysDeny, `${path}()`);
    },
  });
}

/** 普通导出：可调用、可属性访问 */
export function callable(path = "stub"): any {
  return makeProxy(false, path);
}

/** hook 返回值：解构安全；布尔语义的键返回 false（默认关闭） */
export function hookResult(path = "hook"): any {
  return makeProxy(true, path);
}

/** 显式的"拒绝/关闭"值，用于 is/has/can 这类导出 */
export const denied: any = false;

/** 显式的空集合，用于 media / list 这类导出 */
export const emptyList: any[] = [];
