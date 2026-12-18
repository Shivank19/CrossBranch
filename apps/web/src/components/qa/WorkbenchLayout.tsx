import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

type Theme = "light" | "dark" | "system";

export function ThemeControls() {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    try {
      const saved = localStorage.getItem("crossbranch.theme");
      if (saved === "light" || saved === "dark" || saved === "system") setTheme(saved);
    } catch {
      /* Optional preference. */
    }
  }, []);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.classList.toggle(
        "dark",
        theme === "dark" || (theme === "system" && media.matches),
      );
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  return (
    <div className="theme-controls" role="group" aria-label="Colour theme">
      {(
        [
          { value: "light", icon: Sun },
          { value: "dark", icon: Moon },
          { value: "system", icon: Monitor },
        ] as const
      ).map(({ value, icon: Icon }) => (
        <button
          key={value}
          type="button"
          title={`${value} theme`}
          aria-label={`${value} theme`}
          aria-pressed={theme === value}
          onClick={() => {
            setTheme(value);
            try {
              localStorage.setItem("crossbranch.theme", value);
            } catch {
              /* Optional preference. */
            }
          }}
        >
          <Icon size={15} />
        </button>
      ))}
    </div>
  );
}

export function ResizableWorkspace({
  children,
  selectionKey,
  turnCount,
}: {
  children: ReactNode;
  selectionKey?: string | undefined;
  turnCount: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(390);
  const [maximum, setMaximum] = useState(800);
  const [mobileView, setMobileView] = useState("chat");
  const [resizing, setResizing] = useState(false);
  const clamp = (value: number) => Math.round(Math.max(300, Math.min(maximum, value)));

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem("crossbranch.pane-width"));
      if (Number.isFinite(saved) && saved >= 300) setWidth(Math.min(800, saved));
    } catch {
      /* Optional preference. */
    }
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (matchMedia("(max-width: 800px)").matches) return;
      const max = Math.max(300, Math.min(900, element.clientWidth - 420));
      setMaximum(max);
      setWidth((previous) => Math.min(previous, max));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (selectionKey) setMobileView("evidence");
  }, [selectionKey]);
  useEffect(() => {
    setMobileView("chat");
  }, [turnCount]);
  useEffect(() => {
    if (!resizing) return;
    const previous = document.body.style.cursor;
    document.body.style.cursor = "col-resize";
    return () => {
      document.body.style.cursor = previous;
    };
  }, [resizing]);

  function save(value: number) {
    try {
      localStorage.setItem("crossbranch.pane-width", String(value));
    } catch {
      /* Optional preference. */
    }
  }

  return (
    <>
      <nav className="mobile-workspace-tabs" aria-label="Workspace pane">
        {(["chat", "evidence"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={mobileView === value}
            onClick={() => setMobileView(value)}
          >
            {value === "chat" ? "Conversation" : "Evidence workspace"}
          </button>
        ))}
      </nav>
      <main
        ref={ref}
        className={`evidence-workbench ${resizing ? "is-resizing" : ""}`}
        data-mobile-view={mobileView}
        style={{ "--chat-width": `${width}px` } as CSSProperties}
      >
        {children}
        <div
          className="pane-divider"
          role="separator"
          aria-label="Resize conversation and evidence panes"
          aria-orientation="vertical"
          aria-valuemin={300}
          aria-valuemax={maximum}
          aria-valuenow={width}
          aria-valuetext={`${width} pixels conversation width`}
          tabIndex={0}
          title="Drag to resize. Arrow keys adjust; double-click resets."
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            setResizing(true);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId) && ref.current)
              setWidth(clamp(event.clientX - ref.current.getBoundingClientRect().left - 6));
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
            setResizing(false);
            save(width);
          }}
          onPointerCancel={() => setResizing(false)}
          onLostPointerCapture={() => setResizing(false)}
          onDoubleClick={() => {
            const next = clamp(390);
            setWidth(next);
            save(next);
          }}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 50 : 20;
            const value =
              event.key === "ArrowLeft"
                ? width - step
                : event.key === "ArrowRight"
                  ? width + step
                  : event.key === "Home"
                    ? 300
                    : event.key === "End"
                      ? maximum
                      : null;
            if (value === null) return;
            event.preventDefault();
            const next = clamp(value);
            setWidth(next);
            save(next);
          }}
        />
      </main>
    </>
  );
}
