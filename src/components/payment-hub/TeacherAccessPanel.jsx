import { useCallback, useEffect, useMemo, useState } from "react";
import { GraduationCap, Loader2, RefreshCw, Trash2, UserPlus, Video } from "lucide-react";
import { showToast } from "./uiBridge";
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from "../../lib/brandSelection";
import {
  createTeacherJoinLink,
  fetchTeacherExamReports,
  fetchTeacherMe,
  fetchTeachers,
  grantTeacher,
  reviewTeacherExamReport,
  revokeTeacher,
} from "./accessClient";

const FEATURES = [
  ["live_class_join", "Join live class"],
  ["live_class_create", "Create live class"],
  ["syllabus_view", "View syllabus"],
  ["exam_results_view", "View exam results"],
  ["exam_khata_review", "Review khata / answer sheets"],
  ["student_tracking", "Student progress tracking"],
];

function featureLabel(key) {
  return FEATURES.find(([id]) => id === key)?.[1] || key;
}

function parseList(text) {
  return String(text || "").split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
}

// Teacher access is EMAIL ONLY and brand scoped: a teacher can only open their own
// live classes and syllabus. The Worker refuses every invoice / payment / order
// route for a teacher with `403 teacher_payment_denied`.
export default function TeacherAccessPanel({
  brands = [],
  selectedBrandId: sharedBrandId = "",
  setSelectedBrandId: setSharedBrandId,
}) {
  const [selfPanel, setSelfPanel] = useState(null);
  const [reports, setReports] = useState([]);
  const [reportForms, setReportForms] = useState({});
  const [reviewing, setReviewing] = useState("");
  const [joinBusy, setJoinBusy] = useState("");
  const [localBrandId, setLocalBrandId] = useState("");
  const hasSharedBrandSetter = typeof setSharedBrandId === "function";
  const brandId = hasSharedBrandSetter ? String(sharedBrandId || "") : localBrandId;
  const setBrandId = (next) => {
    const resolved = typeof next === "function" ? next(brandId) : next;
    const value = resolved ? String(resolved) : "";
    setLocalBrandId(value);
    if (hasSharedBrandSetter) setSharedBrandId(value);
  };
  const [teacherEmail, setTeacherEmail] = useState("");
  const [allCourses, setAllCourses] = useState(false);
  const [scopeText, setScopeText] = useState("");
  const [selectedFeatures, setSelectedFeatures] = useState(["live_class_join", "syllabus_view"]);
  const [teachers, setTeachers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revoking, setRevoking] = useState("");

  // Teacher Self-Panel detection: a logged-in teacher sees ONLY their own desk.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = await fetchTeacherMe();
      if (cancelled || !result.ok || !result.data?.teacher) return;
      setSelfPanel(result.data.teacher);
      const rep = await fetchTeacherExamReports();
      if (!cancelled && rep.ok) setReports(Array.isArray(rep.data.reports) ? rep.data.reports : []);
    })();
    return () => { cancelled = true; };
  }, []);

  const selfFeatures = useMemo(
    () => (Array.isArray(selfPanel?.features) ? selfPanel.features : []),
    [selfPanel],
  );
  const selfScope = useMemo(
    () => (Array.isArray(selfPanel?.scope) ? selfPanel.scope : []),
    [selfPanel],
  );
  const pendingReports = reports.filter((report) => report.status === "pending");

  async function refreshReports() {
    const rep = await fetchTeacherExamReports();
    if (rep.ok) setReports(Array.isArray(rep.data.reports) ? rep.data.reports : []);
  }

  async function reviewReport(report, resolved) {
    const form = reportForms[report.report_id] || {};
    const reviewedMark = String(form.reviewed_mark || "").trim();
    setReviewing(report.report_id);
    const result = await reviewTeacherExamReport({
      brand_code: report.brand_code,
      course_id: report.course_id,
      subject_id: report.subject_id,
      exam_id: report.exam_id,
      report_id: report.report_id,
      teacher_feedback: form.feedback || "",
      reviewed_mark: reviewedMark === "" ? undefined : Number(reviewedMark),
      status: resolved ? "resolved" : "reviewed",
    });
    setReviewing("");
    if (!result.ok) {
      showToast(result.data.message || "Could not save the review.", "error");
      return;
    }
    showToast("Review saved. The student now sees the updated status and final mark.", "success");
    await refreshReports();
  }

  async function openJoinLink(klass, mode) {
    const busyKey = `${mode}:${klass.course_id}:${klass.class_id || klass.id || ""}`;
    setJoinBusy(busyKey);
    const result = await createTeacherJoinLink({
      course_id: klass.course_id,
      class_id: klass.class_id || klass.id || "",
      mode,
    });
    setJoinBusy("");
    if (!result.ok || !result.data?.join_link) {
      showToast(result.data.message || "Could not create the join link.", "error");
      return;
    }
    window.open(result.data.join_link, "_blank", "noopener");
  }

  useEffect(() => {
    const nextBrandId = pickReadyBrandId(brands, brandId);
    if (nextBrandId !== brandId) setBrandId(nextBrandId);
  }, [brands, brandId]);

  const load = useCallback(async () => {
    if (!brandId) {
      setTeachers([]);
      return;
    }
    setLoading(true);
    const result = await fetchTeachers(brandId);
    setLoading(false);
    if (!result.ok) {
      showToast(result.data.message || "Could not load teachers.", "error");
      return;
    }
    setTeachers(Array.isArray(result.data.teachers) ? result.data.teachers : []);
  }, [brandId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function grant() {
    if (!brandId || !teacherEmail.trim()) {
      showToast("Choose a brand and enter the teacher email.", "error");
      return;
    }
    const scope = allCourses
      ? [{ course_id: "*", subjects: [] }]
      : parseList(scopeText)
        .map((line) => {
          const [coursePart, ...subjectParts] = line.split(":");
          return {
            course_id: coursePart.trim(),
            subjects: subjectParts.join(":").split("|").map((s) => s.trim()).filter(Boolean),
          };
        })
        .filter((entry) => entry.course_id);
    setSaving(true);
    const result = await grantTeacher({
      brand_id: brandId,
      teacher_email: teacherEmail.trim(),
      status: "active",
      scope,
      features: selectedFeatures,
    });
    setSaving(false);
    if (!result.ok) {
      showToast(result.data.message || "Could not add this teacher.", "error");
      return;
    }
    setTeacherEmail("");
    setScopeText("");
    setAllCourses(false);
    showToast("Teacher added. They now see only their own live classes and syllabus.", "success");
    await load();
  }

  async function revoke(teacher) {
    setRevoking(teacher.teacher_email || "");
    const result = await revokeTeacher({ brand_id: brandId, teacher_email: teacher.teacher_email });
    setRevoking("");
    if (!result.ok) {
      showToast(result.data.message || "Could not revoke this teacher.", "error");
      return;
    }
    showToast("Teacher access revoked.", "success");
    await load();
  }

  if (selfPanel) {
    const classes = Array.isArray(selfPanel.classes) ? selfPanel.classes : [];
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
          <h2 className="flex items-center gap-2 text-lg font-bold text-white">
            <GraduationCap className="h-5 w-5 text-emerald-400" />
            Teacher Self-Panel
          </h2>
          <p className="mt-1 text-sm text-slate-300">
            Showing only your granted courses/subjects, classes and pending AI mark reports. Payments, invoices
            and orders always stay blocked for teachers.
          </p>
          <p className="mt-2 text-xs text-slate-400">
            Scope: {selfScope.length === 0 ? "All granted courses" : selfScope.map((e) => `${e.course_id}${e.subjects?.length ? ` (${e.subjects.join(", ")})` : ""}`).join(" · ")}
            {" · "}Features: {selfFeatures.map(featureLabel).join(", ") || "—"}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
          <h3 className="font-bold text-white">Your live classes</h3>
          {classes.length === 0 ? (
            <p className="mt-2 text-sm text-slate-400">No classes in your granted scope yet.</p>
          ) : (
            <div className="mt-3 space-y-2">
              {classes.map((klass, idx) => (
                <div key={`${klass.course_id}:${klass.class_id || idx}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
                  <span className="text-sm text-slate-200">{klass.title || klass.class_name || klass.class_id || "Class"} <span className="text-slate-500">· {klass.course_id}{klass.subject ? ` · ${klass.subject}` : ""}</span></span>
                  <span className="flex gap-2">
                    {selfFeatures.includes("live_class_join") && (
                      <button type="button" disabled={joinBusy !== ""} onClick={() => void openJoinLink(klass, "join")} className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 px-2.5 py-1.5 text-xs font-semibold text-emerald-200 disabled:opacity-50"><Video className="h-3.5 w-3.5" /> Join</button>
                    )}
                    {selfFeatures.includes("live_class_create") && (
                      <button type="button" disabled={joinBusy !== ""} onClick={() => void openJoinLink(klass, "create")} className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 px-2.5 py-1.5 text-xs font-semibold text-cyan-200 disabled:opacity-50"><Video className="h-3.5 w-3.5" /> Create</button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-white">Pending AI Mark Reports ({pendingReports.length})</h3>
            <button type="button" onClick={() => void refreshReports()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-200"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
          </div>
          {reports.length === 0 ? (
            <p className="mt-2 text-sm text-slate-400">No mark reports routed to you yet.</p>
          ) : (
            <div className="mt-3 space-y-3">
              {reports.map((report) => (
                <article key={report.report_id} className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                  <p className="text-sm font-semibold text-slate-100">
                    {report.student_id} · AI mark: {report.ai_mark ?? "—"} <span className="font-normal text-slate-400">· {report.status || "pending"}</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-500">{report.course_id} · {report.subject_id || report.subject || ""} · exam {report.exam_id}</p>
                  <p className="mt-1 text-sm text-slate-300">{report.reason}</p>
                  {report.teacher_feedback && <p className="mt-1 text-sm text-emerald-200">Your feedback: {report.teacher_feedback}</p>}
                  <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_140px_auto_auto]">
                    <input
                      value={(reportForms[report.report_id] || {}).feedback || ""}
                      onChange={(event) => setReportForms((current) => ({ ...current, [report.report_id]: { ...current[report.report_id], feedback: event.target.value } }))}
                      placeholder="Teacher feedback"
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                    />
                    <input
                      type="number"
                      value={(reportForms[report.report_id] || {}).reviewed_mark || ""}
                      onChange={(event) => setReportForms((current) => ({ ...current, [report.report_id]: { ...current[report.report_id], reviewed_mark: event.target.value } }))}
                      placeholder="Reviewed mark"
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                    />
                    <button type="button" disabled={reviewing === report.report_id} onClick={() => void reviewReport(report, false)} className="rounded-lg border border-cyan-500/30 px-3 py-2 text-sm font-semibold text-cyan-200 disabled:opacity-50">Mark reviewed</button>
                    <button type="button" disabled={reviewing === report.report_id} onClick={() => void reviewReport(report, true)} className="rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50">Resolve</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
        <h2 className="flex items-center gap-2 text-lg font-bold text-white">
          <GraduationCap className="h-5 w-5 text-emerald-400" />
          Teacher live class access
        </h2>
        <p className="mt-1 text-sm text-slate-300">
          Add a teacher by email and grant one or more courses (specific subjects inside each course, or All
          Courses) plus feature toggles. A teacher only sees their own live classes and syllabus — never an
          invoice, a payment or an order. The 1-click signed guest Teacher Join Link stays available for guest teachers.
        </p>
      </div>

      <div className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4 sm:grid-cols-2">
        <label className="text-sm text-slate-300">
          Brand
          <select
            value={brandId}
            onChange={(event) => setBrandId(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
          >
            {brands.map((brand, idx) => (
              <option
                key={brandOptionKey(brand, idx)}
                value={brandOptionValue(brand)}
                disabled={isBrandProcessing(brand) || isBrandFailed(brand) || !brand?.id}
              >
                {brandOptionLabel(brand)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm text-slate-300">
          Teacher email
          <input
            type="email"
            value={teacherEmail}
            onChange={(event) => setTeacherEmail(event.target.value)}
            placeholder="teacher@example.com"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white"
          />
        </label>
      </div>

      {!brands.length && (
        <p className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-sm text-amber-200">
          Create a brand before adding a teacher.
        </p>
      )}

      <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
        <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-200">
          <input type="checkbox" checked={allCourses} onChange={(event) => setAllCourses(event.target.checked)} className="accent-emerald-500" />
          All Courses (whole brand catalogue)
        </label>
        <label className="mt-3 block text-sm text-slate-300">
          Course scope — one course per line: <span className="text-slate-500">course_id:Subject 1|Subject 2</span> (subjects optional)
          <textarea
            value={scopeText}
            onChange={(event) => setScopeText(event.target.value)}
            disabled={allCourses}
            rows={3}
            placeholder={"math-101:Algebra|Geometry\nphysics-201"}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-white disabled:opacity-50"
          />
        </label>
        <p className="mt-3 text-sm font-semibold text-slate-200">Feature toggles</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(([key, label]) => (
            <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={selectedFeatures.includes(key)}
                onChange={(event) => setSelectedFeatures((current) => (event.target.checked ? [...current, key] : current.filter((item) => item !== key)))}
                className="accent-emerald-500"
              />
              {label}
            </label>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={grant}
          disabled={saving || !brands.length}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
          Add teacher
        </button>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-200"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Refresh
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-800">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-900/70 text-left text-xs uppercase tracking-wide text-slate-400">
            <tr>
              <th className="px-4 py-3">Teacher email</th>
              <th className="px-4 py-3">Brand</th>
              <th className="px-4 py-3">Scope / Features</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Granted by</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {teachers.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  {loading ? "Loading…" : "No teacher is assigned to this brand yet."}
                </td>
              </tr>
            )}
            {teachers.map((teacher) => (
              <tr key={teacher.id || teacher.teacher_email} className="bg-slate-900/30">
                <td className="px-4 py-3 text-white">{teacher.teacher_email}</td>
                <td className="px-4 py-3 text-slate-300">{teacher.brand_name || teacher.brand_unique_code || ""}</td>
                <td className="px-4 py-3 text-xs text-slate-400">
                  {(Array.isArray(teacher.scope) ? teacher.scope : []).map((e) => `${e.course_id}${e.subjects?.length ? ` (${e.subjects.join(", ")})` : ""}`).join(" · ") || "—"}
                  {(Array.isArray(teacher.features) && teacher.features.length) ? <span className="block text-slate-500">{teacher.features.map(featureLabel).join(", ")}</span> : null}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`rounded-full px-2 py-1 text-xs font-semibold ${
                      teacher.status === "active"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-slate-700/50 text-slate-300"
                    }`}
                  >
                    {teacher.status || "active"}
                  </span>
                </td>
                <td className="px-4 py-3 text-slate-400">{teacher.granted_by_email || ""}</td>
                <td className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => void revoke(teacher)}
                    disabled={teacher.status !== "active" || revoking === teacher.teacher_email}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-300 disabled:opacity-40"
                  >
                    {revoking === teacher.teacher_email
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <Trash2 className="h-3.5 w-3.5" />}
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
