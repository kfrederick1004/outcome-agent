import { readFile } from "node:fs/promises";
import path from "node:path";
import { getResumeVersion, repoRoot } from "@outcome/db";
import { getDb } from "../../../../lib/db";

/** Serves a resume version's file, only from the repo's resumes/ folder. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response("Not found", { status: 404 });
  const resume = await getResumeVersion(getDb(), id);
  if (!resume?.filePath) return new Response("This resume version has no file in profile.yaml.", { status: 404 });

  const dir = path.join(/*turbopackIgnore: true*/ repoRoot(), "resumes");
  const file = path.resolve(/*turbopackIgnore: true*/ repoRoot(), resume.filePath);
  if (!file.startsWith(dir + path.sep)) return new Response("Resume files must be inside resumes/.", { status: 403 });
  try {
    const body = await readFile(/*turbopackIgnore: true*/ file);
    const type = file.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream";
    return new Response(body, {
      headers: { "content-type": type, "content-disposition": `inline; filename="${path.basename(file).replace(/"/g, "")}"` },
    });
  } catch {
    return new Response(`File not found: ${resume.filePath}. Copy your resume there.`, { status: 404 });
  }
}
