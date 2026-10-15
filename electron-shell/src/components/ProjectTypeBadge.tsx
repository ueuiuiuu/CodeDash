import type { ProjectType } from "../store/projects";

const LABELS: Record<ProjectType, string> = {
  standard: "Standard",
  info: "Info",
  clean: "Clean",
  learn: "Learn",
  langfuse: "Langfuse",
};

type Props = {
  type: ProjectType;
};

export default function ProjectTypeBadge({ type }: Props) {
  return (
    <span className={`project-type-badge ${type}`}>{LABELS[type]}</span>
  );
}