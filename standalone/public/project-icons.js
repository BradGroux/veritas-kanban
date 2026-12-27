// Keys are persisted in projectInfo and shared with the workspace API.
export const projectIcons = Object.freeze({
  FolderKanban: "Project folder", Folder: "Folder", Kanban: "Board",
  LayoutGrid: "Grid", Layers: "Layers", Boxes: "Packages",
  ClipboardCheck: "Checklist", ListTodo: "Tasks", Flag: "Flag",
  CodeXml: "Code", GitBranch: "Branch", Bot: "Agent",
  Laptop: "Laptop", Globe: "Globe", ShieldCheck: "Security",
  LockKeyhole: "Lock", Zap: "Lightning", Activity: "Activity",
  Users: "Team", UserRound: "Person", MessageSquare: "Chat",
  BookOpen: "Book", NotebookText: "Notebook", FileText: "Document",
  Pencil: "Pencil", Tags: "Labels", Paperclip: "Attachment",
  ChartColumn: "Chart", ChartNoAxesCombined: "Growth", CalendarDays: "Calendar",
  Clock: "Clock", Timer: "Timer", Pin: "Pin",
  Inbox: "Inbox", Coffee: "Coffee", Sparkles: "Sparkles",
});

// Persist the preset name. Only the renderer resolves it to a swatch.
export const projectPalette = Object.freeze({
  Blue: "#4679c8", Purple: "#9862bf", Green: "#328543", Amber: "#ba5c23",
  Rose: "#d14671", Cyan: "#0085a6", Indigo: "#6f6adf", Coral: "#da5540",
  Teal: "#0a958a", Lime: "#6f901f", Gold: "#b17a00", Slate: "#6c7a92",
});

export function validProjectColors(board) {
  return board?.projectInfo === undefined ||
    (Array.isArray(board.projectInfo) && board.projectInfo.every(info =>
      info?.color === undefined ||
      (typeof info.color === "string" && Object.hasOwn(projectPalette, info.color))));
}
