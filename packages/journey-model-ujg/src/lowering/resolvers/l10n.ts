import { invalid } from "../../document.js";
import type { Id, ModelMessageMeta, UjgModel } from "../../model/model.js";
import { required } from "../refs.js";

/** The text of a Message, or of a MessageMeta in its default Locale. */
export function resolveMessage(model: UjgModel, id: Id | undefined): string | undefined {
  if (id === undefined) return undefined;
  const meta = model.messageMetas.get(id);
  if (meta) return resolveMessageMeta(model, meta);
  const message = model.messages.get(id);
  if (!message) invalid(`Expected ${id} to be MessageMeta or Message`);
  if (message.value === undefined) invalid(`Missing ${id}.messageValue`);
  return message.value;
}

function resolveMessageMeta(model: UjgModel, meta: ModelMessageMeta): string {
  if (meta.defaultLocale === undefined) invalid(`Missing ${meta.id}.defaultLocale`);
  required(model.locales, meta.defaultLocale, "Locale");
  const messages = [...model.messages.values()].filter((message) => message.meta === meta.id && message.locale === meta.defaultLocale);
  if (messages.length !== 1) invalid(`Expected one Message for ${meta.id} and ${meta.defaultLocale}, found ${messages.length}`);
  if (messages[0].value === undefined) invalid(`Missing ${messages[0].id}.messageValue`);
  return messages[0].value;
}
