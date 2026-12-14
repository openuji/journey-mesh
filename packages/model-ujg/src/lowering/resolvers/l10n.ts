import { invalid } from "../../errors.js";
import type { UjgModel } from "../../model/model.js";
import type { Id } from "../../modules/core.js";
import type { ModelMessageMeta } from "../../modules/l10n.js";
import { required } from "../refs.js";

/** The text of a Message, or of a MessageMeta in its default Locale. */
export function resolveMessage(model: UjgModel, id: Id | undefined): string | undefined {
  if (id === undefined) return undefined;
  const meta = model.l10n.messageMetas.get(id);
  if (meta) return resolveMessageMeta(model, meta);
  const message = model.l10n.messages.get(id);
  if (!message) invalid(`Expected ${id} to be MessageMeta or Message`);
  if (message.value === undefined) invalid(`Missing ${id}.messageValue`);
  return message.value;
}

function resolveMessageMeta(model: UjgModel, meta: ModelMessageMeta): string {
  if (meta.defaultLocale === undefined) invalid(`Missing ${meta.id}.defaultLocale`);
  required(model.l10n.locales, meta.defaultLocale, "Locale");
  const messages = [...model.l10n.messages.values()].filter((message) => message.meta === meta.id && message.locale === meta.defaultLocale);
  if (messages.length !== 1) invalid(`Expected one Message for ${meta.id} and ${meta.defaultLocale}, found ${messages.length}`);
  if (messages[0].value === undefined) invalid(`Missing ${messages[0].id}.messageValue`);
  return messages[0].value;
}
