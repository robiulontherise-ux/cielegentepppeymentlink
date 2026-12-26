import { useCallback, useEffect, useState } from "react";
import { GraduationCap, Loader2, RefreshCw, Trash2, UserPlus } from "lucide-react";
import { showToast } from "./uiBridge";
import { fetchTeachers, grantTeacher, revokeTeacher } from "./accessClient";

// Teacher access is EMAIL ONLY and brand scoped: a teacher can only open their own
// live classes and syllabus. The Worker refuses every invoice / payment / order
// route for a teacher with `403 teacher_payment_denied`.
export default function TeacherAccessPanel({ brands = [] }) {
  const [brandId, setBrandId] = useState("");
  const [teacherEmail, setTeacherEmail] = useState("");
  const [teachers, setTeachers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revoking, setRevoking] = useState("");

  useEffect(() => {
    if (!brandId && brands.length) setBrandId(String(brands[0].id));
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
    setSaving(true);
    const result = await grantTeacher({ brand_id: brandId, teacher_email: teacherEmail.trim(), status: "active" });
    setSaving(false);
    if (!result.ok) {
      showToast(result.data.message || "Could not add this teacher.", "error");
      return;
    }
    setTeacherEmail("");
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

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
        <h2 className="flex items-center gap-2 text-lg font-bold text-white">
          <GraduationCap className="h-5 w-5 text-emerald-400" />
          Teacher live class access
        </h2>
        <p className="mt-1 text-sm text-slate-300">
          Add a teacher by email. A teacher only sees their own live classes and syllabus — never an invoice,
          a payment or an order. The 1-click signed guest Teacher Join Link stays available for guest teachers.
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
            {brands.map((brand) => (
              <option key={brand.id} value={String(brand.id)}>{brand.name || brand.id}</option>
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
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Granted by</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {teachers.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                  {loading ? "Loading…" : "No teacher is assigned to this brand yet."}
                </td>
              </tr>
            )}
            {teachers.map((teacher) => (
              <tr key={teacher.id || teacher.teacher_email} className="bg-slate-900/30">
                <td className="px-4 py-3 text-white">{teacher.teacher_email}</td>
                <td className="px-4 py-3 text-slate-300">{teacher.brand_name || teacher.brand_unique_code || ""}</td>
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
