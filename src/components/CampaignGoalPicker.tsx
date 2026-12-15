import { MousePointerClick, ShoppingCart, UserPlus } from "lucide-react";

import {
  CAMPAIGN_GOALS,
  type CampaignGoal,
} from "@/lib/meta/campaign-goal";

const GOAL_ICONS = {
  besuche: MousePointerClick,
  leads: UserPlus,
  verkaeufe: ShoppingCart,
} as const;

/**
 * Einstieg in den Kampagnenstart: zuerst das Werbeziel wählen, dann erscheint
 * nur die passende Eingabemaske. Reine Navigation per Link, keine Meta-Aktion.
 */
export function CampaignGoalPicker({
  selected,
}: {
  selected: CampaignGoal | null;
}) {
  return (
    <section
      aria-labelledby="campaign-goal-heading"
      className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6"
      id="werbeziel"
    >
      <h2
        className="text-lg font-extrabold tracking-tight text-slate-950"
        id="campaign-goal-heading"
      >
        {selected ? "Werbeziel" : "Was soll deine Kampagne erreichen?"}
      </h2>
      {selected ? null : (
        <p className="mt-1 text-sm leading-6 text-slate-600">
          Wähle das Werbeziel. Danach siehst du genau die Eingaben, die du für
          dieses Ziel brauchst, und kannst die Kampagne direkt starten.
        </p>
      )}
      <div className="mt-4 grid gap-3 md:grid-cols-3" role="list">
        {CAMPAIGN_GOALS.map((goal) => {
          const Icon = GOAL_ICONS[goal.value];
          const active = selected === goal.value;
          return (
            <a
              aria-current={active ? "page" : undefined}
              className={`flex items-start gap-3 rounded-xl border p-4 transition ${
                active
                  ? "border-blue-600 bg-blue-50 ring-2 ring-blue-600"
                  : "border-slate-200 bg-white hover:border-blue-300 hover:bg-blue-50/40"
              }`}
              href={`/dashboard/traffic-launch?ziel=${goal.value}`}
              key={goal.value}
              role="listitem"
            >
              <span
                className={`grid size-10 shrink-0 place-items-center rounded-xl ${
                  active ? "bg-blue-600 text-white" : "bg-blue-50 text-blue-700"
                }`}
              >
                <Icon className="size-5" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-extrabold text-slate-950">
                  {goal.label}
                </span>
                {selected ? null : (
                  <span className="mt-1 block text-xs leading-5 text-slate-600">
                    {goal.description}
                  </span>
                )}
              </span>
            </a>
          );
        })}
      </div>
    </section>
  );
}
