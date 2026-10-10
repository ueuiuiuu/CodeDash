/**
 * 中间区域的 learn 虚拟文档宿主
 *
 * EditorPanel 检测到活动标签是 learn:// 路径时渲染本组件，由它按路由分派到具体视图。
 */

import { useMemo } from "react";
import { parseLearnDoc } from "../../store/virtual-docs";
import ArtifactView from "./ArtifactView";
import BankView from "./BankView";
import CollectionView from "./CollectionView";
import PortableRecordView from "./PortableRecordView";
import QuestionView from "./QuestionView";
import StatsView from "./StatsView";

type Props = {
  docKey: string;
};

export default function LearnDocHost({ docKey }: Props) {
  const route = useMemo(() => parseLearnDoc(docKey), [docKey]);

  if (!route) {
    return (
      <div className="learn-doc">
        <div className="learn-empty">未知的学习窗口：{docKey}</div>
      </div>
    );
  }

  switch (route.kind) {
    case "bank":
      return <BankView folderId={route.folderId} />;
    case "question":
      // key：换题（上一题/下一题原地替换标签）时重新挂载，避免上一题的
      // 答案显隐、编辑态等残留到下一题
      return <QuestionView key={route.questionId} questionId={route.questionId} />;
    case "collection":
      return <CollectionView level={route.level} />;
    case "artifact":
      return <ArtifactView artifactId={route.artifactId} />;
    case "stats":
      return <StatsView />;
    case "record":
      return <PortableRecordView />;
  }
}
