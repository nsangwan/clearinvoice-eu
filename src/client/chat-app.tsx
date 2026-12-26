import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";
import type { UIMessage } from "ai";

interface RepairDiffEntry {
  fieldPath: string;
  btCode?: string;
  before: string;
  after: string;
  actor: string;
  ruleFixed?: string;
}

interface PendingPatch {
  patchId: string;
  invoiceId: string;
  expectedRevision: number;
  summary: string;
  changes: RepairDiffEntry[];
}

interface AgentStateSnapshot {
  activeInvoiceId: string | null;
  revision: number;
  sourceFileName: string | null;
  originalSourceDigest: string | null;
  invoice: Record<string, unknown> | null;
  validation: {
    valid: boolean;
    status?: string;
    profile: string;
    rulesChecked: number;
    errors: Array<{ ruleId: string; btCode: string; fieldPath: string; message: string }>;
    warnings: Array<{ ruleId: string; btCode: string; fieldPath: string; message: string }>;
  } | null;
  reviewItems: Array<{ code: string; fieldPath: string; message: string; options?: string[] }>;
  repairLog: RepairDiffEntry[];
  pendingPatches: PendingPatch[];
  sessionGeneration: number;
}

export interface ChatBridgeController {
  loadInvoice: (params: {
    invoiceId?: string;
    rawInvoice: unknown;
    profile?: string;
    sourceFileName?: string;
    intakeToken?: string;
  }) => Promise<{ invoiceId: string; revision: number; invoice: unknown; validation: unknown } | null>;
  applyManualEdit: (params: {
    invoiceId: string;
    expectedRevision: number;
    invoice: unknown;
    recalculateTotals?: boolean;
    resolvedReviewCodes?: string[];
  }) => Promise<{ ok: boolean; revision: number; invoice: unknown; validation: unknown } | null>;
}

interface ChatAppProps {
  conversationId: string;
  onAgentState: (state: AgentStateSnapshot) => void;
  onControllerReady: (ctrl: ChatBridgeController) => void;
  onSessionCleared: () => void;
}

const TOOL_LABELS: Readonly<Record<string, string>> = {
  inspect_invoice: "Inspecting invoice rules",
  auto_repair_invoice: "Recalculating totals & unit codes",
  propose_invoice_patch: "Preparing invoice change",
  explain_rule: "Looking up rule specification",
  check_export_readiness: "Checking export readiness",
};

/** Safe inline markdown renderer (bold + inline code, zero raw HTML). */
function renderInlineMarkdown(line: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) nodes.push(line.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) {
      nodes.push(<strong key={`${keyPrefix}-b-${idx++}`}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`")) {
      nodes.push(<code key={`${keyPrefix}-c-${idx++}`}>{tok.slice(1, -1)}</code>);
    }
    last = m.index + tok.length;
  }
  if (last < line.length) nodes.push(line.slice(last));
  return nodes;
}

function SafeMarkdown({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = (key: string) => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={key} className="ci-chat-list">
        {listItems.map((item, i) => (
          <li key={`${key}-${i}`}>{renderInlineMarkdown(item, `${key}-${i}`)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  lines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (/^[-*]\s+/.test(trimmed)) {
      listItems.push(trimmed.replace(/^[-*]\s+/, ""));
    } else {
      flushList(`ul-${idx}`);
      if (trimmed) {
        blocks.push(
          <p key={`p-${idx}`} className="ci-chat-p">
            {renderInlineMarkdown(trimmed, `p-${idx}`)}
          </p>
        );
      }
    }
  });
  flushList("ul-end");
  return <>{blocks}</>;
}

function InvoiceChatApp({
  conversationId,
  onAgentState,
  onControllerReady,
  onSessionCleared,
}: ChatAppProps) {
  const [agentState, setAgentState] = useState<AgentStateSnapshot | null>(null);
  const [input, setInput] = useState("");
  const [busyPatchId, setBusyPatchId] = useState<string | null>(null);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const agent = useAgent<AgentStateSnapshot>({
    agent: "invoice-agent",
    name: conversationId,
    onStateUpdate: (nextState) => {
      setAgentState(nextState);
      onAgentState(nextState);
    },
  });

  const { messages, sendMessage, clearHistory, status, stop } = useAgentChat({
    agent,
  });

  const isStreaming = status === "submitted" || status === "streaming";

  useEffect(() => {
    onControllerReady({
      loadInvoice: async (params) => {
        try {
          return (await agent.call("loadInvoice", [params])) as {
            invoiceId: string;
            revision: number;
            invoice: unknown;
            validation: unknown;
          };
        } catch {
          return null;
        }
      },
      applyManualEdit: async (params) => {
        try {
          return (await agent.call("applyManualEdit", [params])) as {
            ok: boolean;
            revision: number;
            invoice: unknown;
            validation: unknown;
          };
        } catch {
          return null;
        }
      },
    });
  }, [agent, onControllerReady]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isStreaming, agentState?.pendingPatches?.length]);

  const suggestedPrompts = useMemo(() => {
    const errors = agentState?.validation?.errors ?? [];
    const prompts: string[] = [];
    if (errors.some((e) => ["BR-CO-15", "BR-S-09", "BR-CO-14", "PEPPOL-EN16931-R120"].includes(e.ruleId))) {
      prompts.push("Recalculate VAT and document totals");
    }
    if (errors.some((e) => e.ruleId === "BR-DE-6" || e.ruleId === "BR-DE-2")) {
      prompts.push("Set seller contact phone to +49 30 44019200");
    }
    if (errors.some((e) => e.ruleId === "BR-IBAN-MOD97")) {
      prompts.push("Explain BR-IBAN-MOD97 and check the IBAN");
    }
    if (errors.some((e) => e.ruleId === "BR-DE-15" || e.ruleId === "BR-DE-17")) {
      prompts.push("Set buyer Leitweg-ID to 04011000-1234512345-06");
    }
    if (prompts.length < 3) {
      prompts.push("Explain every issue on this invoice and how to fix it");
    }
    if (prompts.length < 3) {
      prompts.push("Check if this invoice is ready to export");
    }
    return prompts.slice(0, 3);
  }, [agentState?.validation?.errors]);

  const submitPrompt = async (text: string) => {
    const clean = text.trim();
    if (!clean || isStreaming) return;
    setChatNotice(null);
    setInput("");
    try {
      await sendMessage({ text: clean });
    } catch {
      setChatNotice("Could not reach the repair assistant. Check your connection and try again.");
    }
  };

  const handleApprovePatch = async (patch: PendingPatch) => {
    if (!agentState) return;
    setBusyPatchId(patch.patchId);
    setChatNotice(null);
    try {
      await agent.call("confirmPendingPatch", [
        {
          invoiceId: patch.invoiceId,
          expectedRevision: agentState.revision,
          patchId: patch.patchId,
        },
      ]);
      setChatNotice("Change approved and invoice re-validated.");
    } catch (err) {
      setChatNotice(err instanceof Error ? err.message : "Could not approve change.");
    } finally {
      setBusyPatchId(null);
    }
  };

  const handleRejectPatch = async (patch: PendingPatch) => {
    setBusyPatchId(patch.patchId);
    try {
      await agent.call("rejectPendingPatch", [
        { invoiceId: patch.invoiceId, patchId: patch.patchId },
      ]);
      setChatNotice("Proposed change dismissed.");
    } finally {
      setBusyPatchId(null);
    }
  };

  const handleClearSession = async () => {
    try {
      await agent.call("resetInvoiceSession", []);
      clearHistory();
      setAgentState(null);
      setChatNotice("Conversation history and saved invoice data deleted.");
      onSessionCleared();
    } catch (err) {
      setChatNotice(
        err instanceof Error
          ? `Could not delete session: ${err.message}`
          : "Could not delete session. Please try again."
      );
    }
  };

  return (
    <div className="ci-chat-shell" role="region" aria-label="Invoice Repair Assistant">
      <div className="ci-chat-header">
        <div>
          <strong className="ci-chat-title">Invoice Repair Assistant</strong>
          <span className="ci-chat-sub">
            {isStreaming ? "Streaming response…" : "Multi-turn repair · Sensitive edits require your approval"}
          </span>
        </div>
        <button type="button" className="ci-chat-clear-btn" onClick={handleClearSession}>
          Clear &amp; delete session
        </button>
      </div>

      <div className="ci-chat-messages" ref={scrollRef} aria-live="polite">
        {messages.length === 0 ? (
          <div className="ci-chat-empty">
            Ask a question about any rule error, recalculate totals, or propose a structured fix (for example: “Set seller phone to +49 30 44019200” or “Explain BR-CO-15”).
          </div>
        ) : (
          messages.map((msg: UIMessage) => (
            <div key={msg.id} className={`ci-chat-msg ci-chat-msg-${msg.role}`}>
              <div className="ci-chat-role">{msg.role === "user" ? "You" : "Assistant"}</div>
              <div className="ci-chat-bubble">
                {msg.parts.map((part, idx) => {
                  if (part.type === "text") {
                    return <SafeMarkdown key={idx} text={part.text} />;
                  }
                  if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
                    const toolPart = part as {
                      type: string;
                      toolName?: string;
                      state?: string;
                      output?: Record<string, unknown>;
                    };
                    const rawName = toolPart.toolName ?? part.type.replace(/^tool-/, "");
                    const label = TOOL_LABELS[rawName] ?? rawName;
                    const done = toolPart.state === "output-available";
                    const errored = toolPart.state === "output-error";
                    const outStatus = toolPart.output?.status;
                    const badgeText = errored
                      ? "Failed"
                      : done
                      ? outStatus === "awaiting_approval"
                        ? "Awaiting approval"
                        : "Done"
                      : "Running…";
                    return (
                      <div key={idx} className={`ci-tool-card ${done ? "is-done" : "is-running"}`}>
                        <span className="ci-tool-name">{label}</span>
                        <span className="ci-tool-badge">{badgeText}</span>
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            </div>
          ))
        )}

        {isStreaming && (
          <div className="ci-chat-thinking" role="status">
            <span className="ci-dot" />
            <span className="ci-dot" />
            <span className="ci-dot" />
            <span>Assistant is checking invoice rules…</span>
          </div>
        )}
      </div>

      {agentState && agentState.pendingPatches && agentState.pendingPatches.length > 0 && (
        <div className="ci-pending-stack" role="region" aria-label="Changes awaiting your approval">
          {agentState.pendingPatches.map((patch) => (
            <div key={patch.patchId} className="ci-pending-card">
              <div className="ci-pending-head">
                <strong>Approval required: {patch.summary}</strong>
                <span className="ci-tool-badge">Awaiting approval</span>
              </div>
              <table className="ci-diff-table">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Current</th>
                    <th>Proposed</th>
                  </tr>
                </thead>
                <tbody>
                  {patch.changes.map((c, i) => (
                    <tr key={i}>
                      <td><code>{c.fieldPath}</code></td>
                      <td>{c.before}</td>
                      <td><strong>{c.after}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="ci-pending-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyPatchId === patch.patchId}
                  onClick={() => handleApprovePatch(patch)}
                >
                  <span className="btn-title">Approve change</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busyPatchId === patch.patchId}
                  onClick={() => handleRejectPatch(patch)}
                >
                  <span className="btn-title">Reject</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {chatNotice && (
        <div className="ci-chat-notice" role="status">
          {chatNotice}
        </div>
      )}

      <div className="ci-chat-chips" role="group" aria-label="Suggested repair prompts">
        {suggestedPrompts.map((p) => (
          <button
            key={p}
            type="button"
            className="chip-btn"
            disabled={isStreaming}
            onClick={() => submitPrompt(p)}
          >
            {p}
          </button>
        ))}
      </div>

      <form
        className="ci-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          submitPrompt(input);
        }}
      >
        <input
          type="text"
          className="ci-chat-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
          }}
          placeholder="Ask to explain an error, recalculate totals, or propose a field fix…"
          aria-label="Message the invoice repair assistant"
          enterKeyHint="send"
          disabled={isStreaming}
        />
        {isStreaming ? (
          <button type="button" className="btn btn-dark ci-chat-send" onClick={() => stop()}>
            <span className="btn-title">Stop</span>
          </button>
        ) : (
          <button type="submit" className="btn btn-primary ci-chat-send" disabled={!input.trim()}>
            <span className="btn-title">Send</span>
          </button>
        )}
      </form>
    </div>
  );
}

let activeRoot: Root | null = null;

export function mountInvoiceChat(
  container: HTMLElement,
  opts: {
    conversationId: string;
    onAgentState: (state: AgentStateSnapshot) => void;
    onControllerReady: (ctrl: ChatBridgeController) => void;
    onSessionCleared: () => void;
  }
): void {
  if (activeRoot) {
    activeRoot.unmount();
  }
  activeRoot = createRoot(container);
  activeRoot.render(
    <InvoiceChatApp
      conversationId={opts.conversationId}
      onAgentState={opts.onAgentState}
      onControllerReady={opts.onControllerReady}
      onSessionCleared={opts.onSessionCleared}
    />
  );
}
