import example from "@/data/example.json";

export const dynamic = "force-static";

/** A finished run for an invented café, so the results can be explored without a key. */
export const GET = () => Response.json(example);
