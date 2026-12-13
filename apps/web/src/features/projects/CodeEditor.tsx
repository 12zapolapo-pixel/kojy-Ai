/**
 * Step 42: the code editor (Monaco), in its own chunk so the Studio opens
 * without waiting for it; it loads when a file is first opened.
 */
import Editor from "@monaco-editor/react";
import "./monaco";

export default function CodeEditor(props: { path: string; dark: boolean; value: string; onChange: (v: string) => void; language: string }) {
  return (
    <Editor key={props.path} theme={props.dark ? "vs-dark" : "vs"} language={props.language} value={props.value}
      onChange={(v) => props.onChange(v ?? "")}
      options={{ minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false, tabSize: 4, automaticLayout: true }} />
  );
}
