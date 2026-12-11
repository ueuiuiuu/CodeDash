/**
 * 占位面板：该功能区尚未实现。
 *
 * 保留它的意义是让布局的导航可以一次性全部接好 —— 用户能点进去看到"这里会有什么"，
 * 而不是点了没反应。随各阶段落地会逐个替换成真实面板。
 */

export default function ComingSoon({ title, note }: { title: string; note: string }) {
  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-base font-bold text-foreground">{title}</h1>
      <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
        <p className="text-sm text-foreground-secondary">该功能区尚未实现</p>
        <p className="mx-auto mt-1 max-w-lg text-xs text-muted-foreground">{note}</p>
      </div>
    </div>
  );
}
