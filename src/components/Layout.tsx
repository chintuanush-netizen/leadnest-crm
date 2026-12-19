import { signOut } from "../lib/signout";
import { useEffect, useState, type ReactNode } from "react";
import { initPush, isApp } from "../lib/native";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useSession } from "../context/Session";
import { supabase } from "../lib/supabase";
import { contactLink, planState } from "../lib/plan";
import { accountLabel } from "../lib/phone";
import logoDark from "../assets/leadnest-logo.webp";
import logoWhite from "../assets/leadnest-logo-white.webp";
import logoMark from "../assets/leadnest-mark.png";
import { useTheme } from "../lib/theme";
import ThemeSwitch from "./ThemeSwitch";
import FollowUpWatcher, { useFollowUpCount } from "./FollowUpWatcher";
import CallReturnPrompt from "./CallReturnPrompt";
import WhatsAppAlertPrompt from "./WhatsAppAlertPrompt";

export function Logo({ onDark = false }: { onDark?: boolean }) {
  const { dark } = useTheme();
  return (
    <div className="logo">
      <img src={onDark || dark ? logoWhite : logoDark} alt="Leadnest" className="logo-img" />
      <span className="logo-tag">CRM</span>
    </div>
  );
}

export default function Layout({ children }: { children: ReactNode }) {
  const { session, workspaces, current, setCurrent, isAdmin, isPlatformAdmin } = useSession();
  const plan = current ? planState(current) : null;
  const dueCount = useFollowUpCount(current?.id, session?.user.id, isAdmin);
  const uid = session?.user.id;
  // Android app: register this phone for new-lead alerts
  useEffect(() => {
    if (uid) initPush(async (token) => { await supabase.rpc("register_push_token", { p_token: token, p_platform: "android" }); }).catch(() => {});
  }, [uid]);

  // Phones: the menu lives in a panel behind the ☰ button
  const [menuOpen, setMenuOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => { setMenuOpen(false); }, [loc.pathname, loc.search]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("keydown", onKey);
    document.documentElement.classList.add("menu-open");
    return () => { document.removeEventListener("keydown", onKey); document.documentElement.classList.remove("menu-open"); };
  }, [menuOpen]);

  const nav = [
    { to: "/overview", label: "Overview", icon: "◧", show: true },
    { to: "/", label: "Leads", icon: "◉", show: true },
    { to: "/followups", label: "Follow-ups", icon: "◷", show: true, badge: dueCount },
    { to: "/ask", label: "Ask AI", icon: "✦", show: true },
    { to: "/integrations", label: "Lead sources", icon: "⇄", show: isAdmin },
    { to: "/team", label: "Team", icon: "☺", show: isAdmin },
    { to: "/settings", label: "Settings", icon: "⚙", show: true },
    { to: "/admin", label: "Admin", icon: "▣", show: isPlatformAdmin },
  ].filter((n) => n.show);

  const here = nav.find((n) => (n.to === "/" ? loc.pathname === "/" : loc.pathname.startsWith(n.to)));

  return (
    <div className="shell">
      <header className="mobile-bar">
        <Link to="/" className="mobile-logo" aria-label="Leads"><img src={logoMark} alt="" /></Link>
        <div className="mobile-title">
          <b className="ellipsis">{current?.name ?? "Leadnest CRM"}</b>
          <span className="muted">Leadnest CRM{here ? ` · ${here.label}` : ""}</span>
        </div>
        <Link to="/followups" className="mobile-icon-btn" aria-label={`Follow-ups${dueCount ? `: ${dueCount} due` : ""}`}>
          <span aria-hidden>◷</span>{dueCount ? <span className="dot-badge">{dueCount > 99 ? "99+" : dueCount}</span> : null}
        </Link>
        <button className="mobile-icon-btn menu-btn" aria-label="Open menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>
          <span className="burger" aria-hidden><i /><i /><i /></span>
        </button>
      </header>
      {menuOpen && <div className="menu-backdrop" onClick={() => setMenuOpen(false)} />}

      <aside className={`sidebar ${menuOpen ? "open" : ""}`} aria-label="Menu">
        <div className="sidebar-top">
          <Logo />
          <button className="mobile-icon-btn menu-close" aria-label="Close menu" onClick={() => setMenuOpen(false)}>✕</button>
        </div>
        {workspaces.length > 1 ? (
          <select className="ws-switch" value={current?.id} onChange={(e) => setCurrent(e.target.value)}>
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        ) : (
          <div className="ws-name">{current?.name}</div>
        )}
        <nav>
          {nav.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => (isActive ? "active" : "")}>
              <span className="nav-icon" aria-hidden>{n.icon}</span>{n.label}
              {"badge" in n && n.badge ? <span className="nav-badge" title="Due today or overdue">{n.badge > 99 ? "99+" : n.badge}</span> : null}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <ThemeSwitch compact />
          {plan && (current?.plan !== "active" || plan.tone !== "ok") && (
            isAdmin && plan.tone !== "ok" && !isApp
              ? <a className={`trial ${plan.tone}`} href="/settings?plans=1">{plan.label} · Upgrade</a>
              : <div className={`trial ${plan.tone}`}>{plan.label}</div>
          )}
          <div className="muted small ellipsis" title={accountLabel(session)}>{accountLabel(session)}</div>
          <button className="link" onClick={() => signOut()}>Sign out</button>
          <span className="muted tiny-ver">Leadnest CRM</span>
        </div>
      </aside>
      <main className="main">{children}</main>
      <FollowUpWatcher wsId={current?.id} userId={session?.user.id} />
      <CallReturnPrompt />
      <WhatsAppAlertPrompt />
    </div>
  );
}
