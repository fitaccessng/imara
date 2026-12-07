import { Extension } from "@tiptap/core";
import Color from "@tiptap/extension-color";
import FontFamily from "@tiptap/extension-font-family";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Table } from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle } from "@tiptap/extension-text-style";
import Underline from "@tiptap/extension-underline";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  CheckSquare,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Redo2,
  Strikethrough,
  Table2,
  Underline as UnderlineIcon,
  Undo2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

const FontSize = Extension.create({
  name: "fontSize",
  addGlobalAttributes() {
    return [{
      types: ["textStyle"],
      attributes: {
        fontSize: {
          default: null,
          parseHTML: (element: HTMLElement) => element.style.fontSize || null,
          renderHTML: (attributes: { fontSize?: string | null }) =>
            attributes.fontSize ? { style: `font-size: ${attributes.fontSize}` } : {},
        },
      },
    }];
  },
});

const extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    link: false,
    underline: false,
  }),
  Markdown,
  Underline,
  Highlight.configure({ multicolor: true }),
  Image.configure({ inline: false, allowBase64: true }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Table.configure({ resizable: true }),
  TableRow,
  TableHeader,
  TableCell,
  Link.configure({
    openOnClick: false,
    autolink: true,
    linkOnPaste: true,
    HTMLAttributes: { target: "_blank", rel: "noopener noreferrer" },
  }),
  TextStyle,
  Color.configure({ types: ["textStyle"] }),
  FontFamily.configure({ types: ["textStyle"] }),
  FontSize,
  TextAlign.configure({ types: ["heading", "paragraph"] }),
  Placeholder.configure({ placeholder: "Start writing your note…" }),
];

type RichNoteEditorProps = {
  initialContent: string;
  onChange: (html: string, text: string) => void;
  onEditorReady?: (editor: Editor) => void;
  onFocus?: () => void;
};

function ToolButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`notes-tool-button${active ? " is-active" : ""}`}
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function RichNoteEditor({ initialContent, onChange, onEditorReady, onFocus }: RichNoteEditorProps) {
  const onChangeRef = useRef(onChange);
  const onEditorReadyRef = useRef(onEditorReady);
  const [toolbarRevision, setToolbarRevision] = useState(0);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  useEffect(() => {
    onEditorReadyRef.current = onEditorReady;
  }, [onEditorReady]);
  const contentType = /^\s*</.test(initialContent) ? "html" : "markdown";

  const editor = useEditor({
    extensions,
    content: initialContent,
    contentType,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "notes-rich-content",
        role: "textbox",
        "aria-label": "Note content",
        "aria-multiline": "true",
        "data-placeholder": "Start writing your note…",
        autocapitalize: "sentences",
        spellcheck: "true",
      },
    },
    onUpdate: ({ editor: currentEditor }) => {
      onChangeRef.current(currentEditor.getHTML(), currentEditor.getText());
      setToolbarRevision((revision) => revision + 1);
    },
    onCreate: ({ editor: currentEditor }) => onEditorReadyRef.current?.(currentEditor),
    onSelectionUpdate: () => setToolbarRevision((revision) => revision + 1),
    onTransaction: () => setToolbarRevision((revision) => revision + 1),
    onFocus,
  }, []);

  if (!editor) return <div className="notes-rich-loading" role="status">Preparing editor…</div>;

  void toolbarRevision;
  const applyHeading = (value: string) => {
    if (value === "paragraph") editor.chain().focus().setParagraph().run();
    else editor.chain().focus().toggleHeading({ level: Number(value) as 1 | 2 | 3 }).run();
  };
  const applyImage = () => {
    const entered = window.prompt("Enter an image URL");
    if (!entered?.trim()) return;
    try {
      const url = new URL(entered.trim(), window.location.origin);
      if (!["http:", "https:"].includes(url.protocol)) {
        window.alert("Only web image URLs are supported.");
        return;
      }
      editor.chain().focus().setImage({ src: url.href, alt: "Note attachment" }).run();
    } catch {
      window.alert("Enter a valid image URL.");
    }
  };

  const applyLink = () => {
    if (editor.isActive("link")) {
      editor.chain().focus().unsetLink().run();
      return;
    }
    const entered = window.prompt("Enter a link URL");
    if (!entered?.trim()) return;
    let url: URL;
    try {
      url = new URL(entered.trim(), window.location.origin);
    } catch {
      window.alert("Enter a valid link URL.");
      return;
    }
    if (!["http:", "https:", "mailto:"].includes(url.protocol)) {
      window.alert("Only web links and email links are supported.");
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: url.href }).run();
  };

  return (
    <section className="notes-rich-editor" aria-label="Note editor">
      <div className="notes-rich-toolbar" role="toolbar" aria-label="Document formatting">
        <div className="notes-tool-group notes-tool-history" role="group" aria-label="History">
          <ToolButton label="Undo" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}><Undo2 size={16} /></ToolButton>
          <ToolButton label="Redo" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}><Redo2 size={16} /></ToolButton>
        </div>
        <span className="notes-tool-separator" aria-hidden="true" />
        <div className="notes-tool-group notes-tool-text" role="group" aria-label="Text style">
          <select
            aria-label="Paragraph style"
            title="Paragraph style"
            value={editor.isActive("heading", { level: 1 }) ? "1" : editor.isActive("heading", { level: 2 }) ? "2" : editor.isActive("heading", { level: 3 }) ? "3" : "paragraph"}
            onChange={(event) => applyHeading(event.target.value)}
          >
            <option value="paragraph">Normal</option>
            <option value="1">Heading 1</option>
            <option value="2">Heading 2</option>
            <option value="3">Heading 3</option>
          </select>
          <select
            aria-label="Font family"
            title="Font family"
            value={editor.getAttributes("textStyle").fontFamily ?? "default"}
            onChange={(event) => event.target.value === "default"
              ? editor.chain().focus().unsetFontFamily().run()
              : editor.chain().focus().setFontFamily(event.target.value).run()}
          >
            <option value="default">Default font</option>
            <option value="Arial">Arial</option>
            <option value="Aptos">Aptos</option>
            <option value="Georgia">Georgia</option>
            <option value="Times New Roman">Times New Roman</option>
            <option value="Verdana">Verdana</option>
          </select>
          <select
            aria-label="Font size"
            title="Font size"
            value={editor.getAttributes("textStyle").fontSize ?? "14px"}
            onChange={(event) => editor.chain().focus().setMark("textStyle", { fontSize: event.target.value }).run()}
          >
            <option value="11px">11</option>
            <option value="12px">12</option>
            <option value="14px">14</option>
            <option value="16px">16</option>
            <option value="18px">18</option>
            <option value="24px">24</option>
            <option value="32px">32</option>
          </select>
        </div>
        <span className="notes-tool-separator" aria-hidden="true" />
        <div className="notes-tool-group" role="group" aria-label="Character formatting">
          <ToolButton label="Bold" active={editor.isActive("bold")} onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={16} /></ToolButton>
          <ToolButton label="Italic" active={editor.isActive("italic")} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={16} /></ToolButton>
          <ToolButton label="Underline" active={editor.isActive("underline")} onClick={() => editor.chain().focus().toggleUnderline().run()}><UnderlineIcon size={16} /></ToolButton>
          <ToolButton label="Strikethrough" active={editor.isActive("strike")} onClick={() => editor.chain().focus().toggleStrike().run()}><Strikethrough size={16} /></ToolButton>
          <label className="notes-color-control" title="Text color">
            <span aria-hidden="true">A</span>
            <input
              type="color"
              aria-label="Text color"
              defaultValue="#26372d"
              onChange={(event) => editor.chain().focus().setColor(event.target.value).run()}
            />
          </label>
          <label className="notes-color-control notes-highlight-control" title="Highlight color">
            <Highlighter size={14} />
            <input
              type="color"
              aria-label="Highlight color"
              defaultValue="#fff29a"
              onChange={(event) => editor.chain().focus().toggleHighlight({ color: event.target.value }).run()}
            />
          </label>
        </div>
        <span className="notes-tool-separator" aria-hidden="true" />
        <div className="notes-tool-group" role="group" aria-label="Paragraph layout">
          <ToolButton label="Align left" active={editor.isActive({ textAlign: "left" })} onClick={() => editor.chain().focus().setTextAlign("left").run()}><AlignLeft size={16} /></ToolButton>
          <ToolButton label="Align center" active={editor.isActive({ textAlign: "center" })} onClick={() => editor.chain().focus().setTextAlign("center").run()}><AlignCenter size={16} /></ToolButton>
          <ToolButton label="Align right" active={editor.isActive({ textAlign: "right" })} onClick={() => editor.chain().focus().setTextAlign("right").run()}><AlignRight size={16} /></ToolButton>
          <ToolButton label="Justify" active={editor.isActive({ textAlign: "justify" })} onClick={() => editor.chain().focus().setTextAlign("justify").run()}><AlignJustify size={16} /></ToolButton>
        </div>
        <span className="notes-tool-separator" aria-hidden="true" />
        <div className="notes-tool-group" role="group" aria-label="Lists and indentation">
          <ToolButton label="Bulleted list" active={editor.isActive("bulletList")} onClick={() => editor.chain().focus().toggleBulletList().run()}><List size={16} /></ToolButton>
          <ToolButton label="Numbered list" active={editor.isActive("orderedList")} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered size={16} /></ToolButton>
          <ToolButton label="Indent list item" disabled={!editor.isActive("listItem")} onClick={() => editor.chain().focus().sinkListItem("listItem").run()}><IndentIncrease size={16} /></ToolButton>
          <ToolButton label="Outdent list item" disabled={!editor.isActive("listItem")} onClick={() => editor.chain().focus().liftListItem("listItem").run()}><IndentDecrease size={16} /></ToolButton>
          <ToolButton label={editor.isActive("link") ? "Remove link" : "Insert link"} active={editor.isActive("link")} onClick={applyLink}><Link2 size={16} /></ToolButton>
          <ToolButton label="Insert image" onClick={applyImage}><ImagePlus size={16} /></ToolButton>
          <ToolButton label="Insert table" onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><Table2 size={16} /></ToolButton>
          <ToolButton label="Checklist" active={editor.isActive("taskList")} onClick={() => editor.chain().focus().toggleTaskList().run()}><CheckSquare size={16} /></ToolButton>
          <ToolButton label="Horizontal line" onClick={() => editor.chain().focus().setHorizontalRule().run()}><Minus size={16} /></ToolButton>
        </div>
      </div>
      <EditorContent editor={editor} />
    </section>
  );
}
