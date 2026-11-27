'use client';

import React from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen flex items-center justify-center px-6 bg-[#FBFAF7] text-[#1F1E1C]">
        <div className="max-w-md w-full space-y-4 border border-[#E4E1DA] rounded-[6px] p-6 bg-[#F3F1EC]">
          <h1 className="text-xl font-semibold">Something went wrong</h1>
          <p className="text-sm text-[#6B6760]">
            An unexpected error occurred while rendering this page.
            {error.digest ? ` (Ref: ${error.digest})` : ''}
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="px-4 py-2 text-sm font-medium rounded-[6px] bg-[#9C3D1C] text-white cursor-pointer"
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
