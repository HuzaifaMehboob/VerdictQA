'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { Label } from './label';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

/**
 * A labelled form control with an optional hint and error. The control gets
 * its id, `aria-describedby` and `aria-invalid` through the render prop, so a
 * screen reader announces the hint and the error with it.
 */
function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: string;
  className?: string;
  children: (props: FieldControlProps) => React.ReactNode;
}) {
  const id = React.useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div data-slot="field" className={cn('grid gap-2', className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        ...(describedBy && { 'aria-describedby': describedBy }),
        ...(error && { 'aria-invalid': true }),
      })}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** A switch row: label and hint on the left, the control on the right. */
function SwitchField({
  label,
  hint,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  children: (props: { id: string; 'aria-describedby'?: string }) => React.ReactNode;
}) {
  const id = React.useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="flex items-start justify-between gap-6 rounded-lg border p-4">
      <div className="grid gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        {hint && (
          <p id={hintId} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
      {children({ id, ...(hintId && { 'aria-describedby': hintId }) })}
    </div>
  );
}

/** A titled group of fields: title on the left, fields on the right on wide screens. */
function FieldGroup({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <fieldset
      className={cn(
        'grid min-w-0 gap-6 border-t py-8 first:border-t-0 first:pt-0 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] lg:gap-12',
        className,
      )}
    >
      <div className="space-y-1">
        <legend className="text-base font-semibold">{title}</legend>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="grid max-w-2xl min-w-0 gap-5">{children}</div>
    </fieldset>
  );
}

export { Field, FieldGroup, SwitchField };
