import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { attendanceText } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { NotesToFinish } from "../components/NotesToFinish";
import { PageTitle } from "../components/PageTitle";
import { StudentLessons } from "../components/StudentLessons";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { lessons, type LessonStudent, type StudentRecord } from "../lib/lessons";

/** Lessons (owner, 2026-12-24): your students, how their last lesson went, make-ups owed, and lessons not marked yet. */
export function Lessons() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ students: LessonStudent[]; lessonServices: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  useEffect(() => {
    if (!business) return;
    lessons.students(business.id).then(setData).catch((e) => setError(e instanceof ApiError ? e.message : "Lessons didn't load."));
  }, [business]);
  if (!business) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");
  const q = search.trim().toLowerCase();
  const shown = (data?.students ?? []).filter((s) => !q || `${s.name} ${s.parentName ?? ""}`.toLowerCase().includes(q));
  const owed = (data?.students ?? []).reduce((n, s) => n + s.makeupsOwed, 0);

  return (
    <div className="stack">
      <PageTitle sub="Your students, attendance and make-up lessons.">Lessons</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <p role="status">Loading…</p>}
      {business.permissions.includes("notes:write") && <NotesToFinish businessId={business.id} card lessonsOnly />}
      {data && !data.lessonServices && (
        <Alert kind="info">
          No service is marked as a lesson yet. {canManage ? <>In <Link to="/services">Services</Link>, tick This is a lesson on each one.</> : "The owner marks them in Services."}
        </Alert>
      )}
      {data && (
        <section className="card stack" aria-labelledby="students-title">
          <h2 id="students-title" style={{ margin: 0 }}>Students ({data.students.length})</h2>
          {owed > 0 && (
            <p style={{ margin: 0 }}>
              <strong>Make-up lessons owed: {owed}</strong>
            </p>
          )}
          {data.students.length === 0 && <p style={{ margin: 0 }}>Nobody yet. Students show here once they have a lesson on the schedule.</p>}
          {data.students.length > 8 && <Field label="Search students" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />}
          {q && <p role="status" className="hint" style={{ margin: 0 }}>{shown.length === 1 ? "1 match." : `${shown.length} matches.`}</p>}
          <ul className="visit-list">
            {shown.map((s) => (
              <li key={s.id}>
                <Link className="card more-link" to={`/lessons/students/${s.id}`}>
                  <strong>{s.name}</strong>
                  <span className="hint">
                    {[s.parentName ? `Parent: ${s.parentName}` : "", s.last ? `Last lesson ${shortDate(s.last.date)}: ${attendanceText(s.last.attendance, s.last.missedChoice, false).toLowerCase()}` : "No lesson marked yet"].filter(Boolean).join(" · ")}
                  </span>
                  {s.makeupsOwed > 0 && <span className="badge badge-warn" style={{ justifySelf: "start" }}>{s.makeupsOwed === 1 ? "1 make-up owed" : `${s.makeupsOwed} make-ups owed`}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** One student's lessons on their own page: also for the owner, whose teachers' students aren't on the owner's client list. */
export function StudentLessonsPage() {
  const { business } = useCurrentBusiness();
  const { clientId = "" } = useParams();
  const [record, setRecord] = useState<StudentRecord | null>(null);
  if (!business) return <p role="status">Loading…</p>;
  return (
    <div className="stack">
      <PageTitle>{record?.name ?? "Student"}</PageTitle>
      <div className="row">
        <Link className="btn btn-secondary" to="/lessons">All students</Link>
        {record?.clientPage && <Link className="btn btn-secondary" to={`/clients/${clientId}`}>Client page</Link>}
      </div>
      <StudentLessons key={clientId} businessId={business.id} clientId={clientId} canMark={business.permissions.includes("schedule:write")} onLoaded={setRecord} />
    </div>
  );
}
