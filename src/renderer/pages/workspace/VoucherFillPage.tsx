import type { JSX } from "react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { VoucherEditor } from "./VoucherEditor";

export function VoucherFillPage({ isActive = true }: { isActive?: boolean }): JSX.Element {
  const navigate = useNavigate();
  const active = useRef(isActive);
  const mounted = useRef(false);
  const [editorKey, setEditorKey] = useState(0);
  active.current = isActive;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  return (
    <VoucherEditor
      key={editorKey}
      isActive={isActive}
      onSaved={() => {
        if (!mounted.current) return;
        setEditorKey((key) => key + 1);
        if (active.current) navigate("/app/voucher/query");
      }}
    />
  );
}
