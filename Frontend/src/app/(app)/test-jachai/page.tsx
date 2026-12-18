import { Suspense } from "react";
import { TestJachaiWorkspace } from "@/components/test-jachai/TestJachaiWorkspace";

function TestJachaiFallback() {
  return (
    <div className="min-h-full w-full bg-white px-4 py-8" lang="bn">
      <div className="mx-auto max-w-[1120px]">
        <div className="h-8 w-56 animate-pulse rounded-md bg-slate-100" />
        <p className="mt-3 text-[14px] text-slate-600">টেস্ট যাচাই লোড হচ্ছে…</p>
      </div>
    </div>
  );
}

export default function TestJachaiPage() {
  return (
    <Suspense fallback={<TestJachaiFallback />}>
      <TestJachaiWorkspace />
    </Suspense>
  );
}
