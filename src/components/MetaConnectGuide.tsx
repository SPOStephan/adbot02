import { CircleCheck } from "lucide-react";

import { META_CONNECT_GUIDE, META_CONNECT_SECTIONS } from "@/lib/help/meta-connect";

export function MetaConnectGuide() {
  return (
    <div className="mt-8 space-y-5" id={META_CONNECT_GUIDE.anchor}>
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-blue-700">
          Kundenhilfe
        </p>
        <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-slate-950">
          {META_CONNECT_GUIDE.title}
        </h2>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-600">
          {META_CONNECT_GUIDE.intro}
        </p>
      </section>
      <ol className="space-y-5">
        {META_CONNECT_SECTIONS.map((section) => (
          <li
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
            id={`${META_CONNECT_GUIDE.anchor}-${section.id}`}
            key={section.id}
          >
            <p className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-[0.18em] text-blue-700">
              <CircleCheck className="size-4" />
              Meta verbinden
            </p>
            <h3 className="mt-2 text-xl font-extrabold tracking-tight text-slate-950">
              {section.title}
            </h3>
            <p className="mt-2 text-sm leading-6 text-slate-600">{section.summary}</p>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-600">
              {section.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  );
}
