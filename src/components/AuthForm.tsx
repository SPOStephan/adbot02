'use client';

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowRight, LoaderCircle, Mail } from "lucide-react";

import { PasswordInput } from "@/components/PasswordInput";
import { normalizeSafeNextPath } from "@/lib/auth/safe-next-path";
import { KIREADY_START_PATH } from "@/lib/kiready/public";
import { APP_SITE_URL } from "@/lib/site-urls";
import { createClient } from "@/lib/supabase/client";

type AuthFormProps = {
  mode: "login" | "register";
  nextPath?: string;
};

export function AuthForm({ mode, nextPath = "/dashboard" }: AuthFormProps) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isLogin = mode === "login";
  const safeNextPath = normalizeSafeNextPath(nextPath);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setNotice(null);

    if (isLogin) {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (signInError) {
        setError("Anmeldung nicht möglich. Bitte E-Mail und Passwort prüfen.");
        setLoading(false);
        return;
      }

      window.location.assign(safeNextPath);
      return;
    }

    const { data, error: signUpError } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: `${APP_SITE_URL}/auth/callback?next=${encodeURIComponent(safeNextPath)}`,
      },
    });

    if (signUpError) {
      setError(signUpError.message);
      setLoading(false);
      return;
    }

    if (data.session) {
      router.push(safeNextPath);
      router.refresh();
      return;
    }

    setNotice(
      "Fast geschafft: Wir haben dir gerade eine E-Mail geschickt. Bitte klicke auf den Bestätigungslink darin. Keine Mail im Postfach? Schau zur Sicherheit auch im Spam- oder Werbung-Ordner nach.",
    );
    setLoading(false);
  }

  const kireadyHref = `${KIREADY_START_PATH}?next=${encodeURIComponent(safeNextPath)}`;

  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      <div className="space-y-2">
        <label className="text-sm font-semibold text-slate-700" htmlFor="email">
          E-Mail-Adresse
        </label>
        <div className="relative">
          <Mail className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-slate-400" />
          <input
            autoComplete="email"
            className="w-full rounded-xl border border-slate-200 bg-white py-3 pl-11 pr-4 text-slate-950 outline-none transition focus:border-blue-500 focus:ring-4 focus:ring-blue-100"
            id="email"
            name="email"
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@unternehmen.de"
            required
            type="email"
            value={email}
          />
        </div>
      </div>

      <PasswordInput
        autoComplete={isLogin ? "current-password" : "new-password"}
        id="password"
        label="Passwort"
        labelAside={
          isLogin ? (
            <Link
              className="text-sm font-semibold text-blue-600 hover:text-blue-700"
              href="/passwort-vergessen"
            >
              Passwort vergessen?
            </Link>
          ) : null
        }
        onChange={setPassword}
        value={password}
      />

      {error ? (
        <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
          {error}
        </p>
      ) : null}

      {notice ? (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800" role="status">
          {notice}
        </p>
      ) : null}

      <button
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-3 font-bold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        disabled={loading}
        type="submit"
      >
        {loading ? <LoaderCircle className="size-5 animate-spin" /> : null}
        {isLogin ? "Sicher anmelden" : "Kostenlos registrieren"}
        {!loading ? <ArrowRight className="size-5" /> : null}
      </button>

      <div className="relative py-1">
        <div className="absolute inset-x-0 top-1/2 h-px bg-slate-200" />
        <p className="relative mx-auto w-fit bg-slate-50 px-3 text-xs font-medium text-slate-400">
          oder
        </p>
      </div>
      <a
        className="flex w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-800 transition hover:bg-slate-50"
        href={kireadyHref}
      >
        <Image
          alt=""
          aria-hidden
          className="size-8 rounded-lg"
          height={32}
          src="/kiready-favicon-v2.png"
          width={32}
        />
        Mit KIready anmelden
      </a>

      <p className="text-center text-sm text-slate-500">
        {isLogin ? "Noch kein Konto?" : "Schon registriert?"}{" "}
        <Link
          className="font-semibold text-blue-600 hover:text-blue-700"
          href={`${APP_SITE_URL}${isLogin ? "/registrieren" : "/login"}`}
        >
          {isLogin ? "Jetzt registrieren" : "Zur Anmeldung"}
        </Link>
      </p>
    </form>
  );
}
