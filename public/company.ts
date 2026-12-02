import { decisionFromMemo, logDecision, MAX_PROFILE_CHARS } from "/engine.js";
import type { Company, Meeting, State } from "/engine.js";

/** What the Company page needs from the app. */
export interface CompanyApp {
  node: <Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    text?: string,
    cls?: string,
  ) => HTMLElementTagNameMap[Tag];
  button: (text: string, fn: () => void, variant?: string) => HTMLButtonElement;
  state: () => State;
  save: () => void;
}
interface Elements {
  "company-form": HTMLFormElement & { elements: HTMLFormControlsCollection & { profile: HTMLTextAreaElement } };
}
const $ = <Id extends string>(id: Id) =>
  document.getElementById(id) as Id extends keyof Elements ? Elements[Id] : HTMLElement;

/** The company profile and decision log that executive calls carry from one to the next. */
export function createCompany(app: CompanyApp) {
  const { node } = app;
  const company = (): Company => {
    const state = app.state();
    state.company ??= { profile: "", decisions: [] };
    state.company.decisions ??= [];
    return state.company;
  };

  function render() {
    const { profile, decisions } = company();
    const field = $("company-form").elements.profile;
    // A profile being typed is not replaced from under the host.
    if (document.activeElement !== field) field.value = profile;
    if (!decisions.length) {
      $("decision-log").replaceChildren(
        node("li", "No decisions yet. Write a decision memo in an executive call, then press Add to decision log.", "muted small"),
      );
      return;
    }
    $("decision-log").replaceChildren(
      ...[...decisions].reverse().map((decision) => {
        const item = node("li"),
          head = node("div", undefined, "decision-log__head"),
          when = new Date(decision.at);
        head.append(
          node("strong", decision.goal),
          node("span", Number.isNaN(when.getTime()) ? "" : when.toLocaleDateString(), "muted small"),
        );
        const remove = app.button("Remove", () => {
          const current = company();
          current.decisions = current.decisions.filter((d) => d.id !== decision.id);
          app.save();
          render();
        }, "ghost");
        remove.setAttribute("aria-label", "Remove the decision on " + decision.goal);
        item.append(head, node("p", decision.text, "decision-log__text small"), remove);
        return item;
      }),
    );
  }

  $("company-form").addEventListener("submit", (event) => {
    event.preventDefault();
    company().profile = $("company-form").elements.profile.value.trim().slice(0, MAX_PROFILE_CHARS);
    app.save();
    $("company-status").textContent = "Saved. The next executive turn will use it.";
  });

  /** Keep a call's decision, replacing the one logged from that call before. */
  function log(meeting: Meeting, memo: string) {
    const text = decisionFromMemo(memo);
    if (!text) return false;
    logDecision(company(), {
      id: crypto.randomUUID(),
      meetingId: meeting.id,
      goal: meeting.goal.slice(0, 300),
      text,
      at: new Date().toISOString(),
    });
    app.save();
    render();
    return true;
  }
  /** Whether this call's decision is in the log. */
  const logged = (meeting: Meeting) => company().decisions.some((d) => d.meetingId === meeting.id);

  return { render, log, logged };
}
