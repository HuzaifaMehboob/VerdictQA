'use client';

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { UnauthorizedError } from '@/lib/api';

/** Sends the browser to the login page whenever the API answers 401. */
function toLoginOnUnauthorized(error: Error) {
  if (error instanceof UnauthorizedError) window.location.assign('/login');
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache({ onError: toLoginOnUnauthorized }),
        mutationCache: new MutationCache({ onError: toLoginOnUnauthorized }),
        defaultOptions: {
          queries: {
            retry: (count, error) => !(error instanceof UnauthorizedError) && count < 2,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
