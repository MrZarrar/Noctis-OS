import { ArrowLeft, Search } from "lucide-react";

export type SearchScope = "palace" | "room";

export interface ChromeProps {
  roomName: string;
  query: string;
  onQuery: (query: string) => void;
  scope: SearchScope;
  onScope: (scope: SearchScope) => void;
  exploring: boolean;
  onExplore: (exploring: boolean) => void;
  onLeave?: () => void;
  onReturnToAtrium?: () => void;
  /** False in rooms with their own controls instead of a palace search. */
  searchable?: boolean;
  /** False where "this room" and "all of the palace" are the same search (the atrium). */
  scopable?: boolean;
}

export function Chrome({
  roomName,
  query,
  onQuery,
  scope,
  onScope,
  exploring,
  onExplore,
  onLeave,
  onReturnToAtrium,

  searchable = true,
  scopable = true,
}: ChromeProps): JSX.Element {
  return (
    <>
      {onReturnToAtrium !== undefined && (
        <button
          type="button"
          className="palace-back palace-back-atrium"
          onClick={onReturnToAtrium}
          style={{ pointerEvents: "auto" }}
        >
          <ArrowLeft size={16} aria-hidden /> Atrium
        </button>
      )}
      {onLeave !== undefined && (
        <button
          type="button"
          className="palace-back palace-back-noctis"
          onClick={onLeave}
          style={{ pointerEvents: "auto" }}
        >
          <ArrowLeft size={16} aria-hidden /> Noctis
        </button>
      )}

      <div className="palace-heading-anchor">
        <div className="palace-heading">
          <h1>{roomName === "The atrium" ? "Thought Palace" : roomName}</h1>
          <hr aria-hidden />
          {searchable && (
            <>
              <div className="palace-search">
                <Search size={17} aria-hidden />
                <input
                  type="search"
                  maxLength={500}
                  value={query}
                  onChange={(event) => {
                    onQuery(event.target.value);
                    onExplore(false);
                  }}
                  placeholder={scope === "room" ? `Search ${roomName.toLowerCase()}` : "Search"}
                  aria-label={scope === "room" ? `Search ${roomName}` : "Search the whole palace"}
                  style={{ pointerEvents: "auto" }}
                />
              </div>
              {scopable && query.trim() !== "" && (
                <div className="palace-search-scope" role="radiogroup" aria-label="Where to search">
                  {(
                    [
                      ["palace", "All of the palace"],
                      ["room", roomName],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={scope === value}
                      onClick={() => onScope(value)}
                      style={{ pointerEvents: "auto" }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {searchable && (
        <div className="palace-explore-anchor" data-exploring={exploring}>
          <button
            type="button"
            className="palace-explore"
            onClick={() => onExplore(!exploring)}
            aria-pressed={exploring}
            style={{ pointerEvents: "auto" }}
          >
            {exploring ? "Browse" : "Hide index"}
          </button>
        </div>
      )}
    </>
  );
}
