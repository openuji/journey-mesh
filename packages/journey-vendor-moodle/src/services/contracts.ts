import { contract, knownFields, nonemptyString, plainObject, recordOf, sourceIdentity, type SourceIdentity } from "@openuji/journey-plugin";

/**
 * A Moodle image built from source. `files` maps source-relative paths to the sha256 of the file the
 * image contains, so a stack can verify that it serves exactly those bytes (for example compiled JS).
 */
export type MoodleImage = Readonly<{ image: string; identity: SourceIdentity; files: Readonly<Record<string, string>> }>;
const parseFiles = recordOf(nonemptyString, "MoodleImage.files");
function parseMoodleImage(value: unknown): MoodleImage {
  const item = plainObject(value, "MoodleImage");
  knownFields(item, ["image", "identity", "files"], "MoodleImage");
  return Object.freeze({
    image: nonemptyString(item.image, "MoodleImage.image"),
    identity: sourceIdentity(item.identity),
    files: parseFiles(item.files)
  });
}
export const moodleImageContract = contract<MoodleImage>("@openuji/moodle-image/v1", parseMoodleImage);
