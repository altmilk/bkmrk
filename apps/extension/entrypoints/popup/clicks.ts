import { repeatedClick } from "@bkmrk/ui";

export function once<E extends MouseEvent>(action: (event: E) => void): (event: E) => void {
  return (event) => {
    if (!repeatedClick(event)) action(event);
  };
}
