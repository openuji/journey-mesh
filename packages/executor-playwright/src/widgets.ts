/** Composite widgets: the item roles that item moves (arrow keys) reach inside their container, where stop moves (Tab) do not. */
export const compositeContainers: Readonly<Record<string, readonly string[]>> = {
  tab: ["tablist"],
  menuitem: ["menu", "menubar"],
  menuitemcheckbox: ["menu", "menubar"],
  menuitemradio: ["menu", "menubar"],
  option: ["listbox"],
  treeitem: ["tree", "treegrid"],
  radio: ["radiogroup"]
};
