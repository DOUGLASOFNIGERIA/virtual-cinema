import { useEffect, useRef, useState } from "react";

/**
 * Six boxes, one code. Handles typing, backspace, arrows and paste. Gaps are
 * allowed while typing; the caller receives the compact digit string.
 */
export function CodeInput({
  value,
  onChange,
  length = 6,
  autoFocus = false,
  disabled = false,
  invalid = false,
}: {
  value: string;
  onChange: (next: string) => void;
  length?: number;
  autoFocus?: boolean;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const [slots, setSlots] = useState<string[]>(() => {
    const compact = value.replace(/\s/g, "");
    return Array.from({ length }, (_, index) => compact[index] ?? "");
  });

  // Adopt values set from outside (auto-fill, reset after a failed attempt).
  useEffect(() => {
    const compact = value.replace(/\s/g, "");
    if (compact !== slots.join("")) {
      setSlots(Array.from({ length }, (_, index) => compact[index] ?? ""));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, length]);

  useEffect(() => {
    if (autoFocus) refs.current[0]?.focus();
  }, [autoFocus]);

  function commit(next: string[]) {
    setSlots(next);
    onChange(next.join(""));
  }

  function place(index: number, text: string) {
    const next = [...slots];
    for (let offset = 0; offset < text.length && index + offset < length; offset += 1) {
      next[index + offset] = text[offset];
    }
    commit(next);
    refs.current[Math.min(index + text.length, length - 1)]?.focus();
  }

  return (
    <div className={`code-input${invalid ? " is-invalid" : ""}`} role="group" aria-label="Verification code">
      {slots.map((digit, index) => (
        <input
          key={index}
          ref={(node) => {
            refs.current[index] = node;
          }}
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          pattern="[0-9]*"
          maxLength={1}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-label={`Digit ${index + 1}`}
          className={digit ? "is-filled" : ""}
          value={digit}
          onChange={(event) => {
            const raw = event.target.value.replace(/\D/g, "");
            if (!raw) {
              const next = [...slots];
              next[index] = "";
              commit(next);
              return;
            }
            place(index, raw);
          }}
          onKeyDown={(event) => {
            if (event.key === "Backspace") {
              if (slots[index]) {
                const next = [...slots];
                next[index] = "";
                commit(next);
              } else if (index > 0) {
                event.preventDefault();
                const next = [...slots];
                next[index - 1] = "";
                commit(next);
                refs.current[index - 1]?.focus();
              }
            }
            if (event.key === "ArrowLeft" && index > 0) refs.current[index - 1]?.focus();
            if (event.key === "ArrowRight" && index < length - 1) refs.current[index + 1]?.focus();
          }}
          onPaste={(event) => {
            event.preventDefault();
            const pasted = event.clipboardData.getData("text").replace(/\D/g, "");
            if (pasted) place(index, pasted.slice(0, length - index));
          }}
        />
      ))}
    </div>
  );
}
