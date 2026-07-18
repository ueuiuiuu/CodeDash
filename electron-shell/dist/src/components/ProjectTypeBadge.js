import { jsx as _jsx } from "react/jsx-runtime";
const LABELS = {
    standard: "Standard",
    info: "Info",
    clean: "Clean",
};
export default function ProjectTypeBadge({ type }) {
    return (_jsx("span", { className: `project-type-badge ${type}`, children: LABELS[type] }));
}
