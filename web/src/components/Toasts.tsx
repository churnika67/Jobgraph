import { useNavigate } from "react-router-dom";
import { useSession } from "../auth";

export function Toasts() {
  const { toasts, dismiss } = useSession();
  const nav = useNavigate();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast" role="status" onClick={() => { dismiss(t.id); if (t.to) nav(t.to); }}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
