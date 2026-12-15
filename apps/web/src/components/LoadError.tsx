import { Button, ErrorNote } from "@haven/ui";

/** Something that couldn't be loaded, with a way to ask for it again. `title` is for when there's no page to show at all. */
export function LoadError({ error, retry, title }: { error: unknown; retry: () => void; title?: string }) {
  if (!error) return null;
  return (
    <div className="space-y-2.5">
      {title && <h1>{title}</h1>}
      <ErrorNote error={error} />
      <Button onClick={retry}>Retry</Button>
    </div>
  );
}
