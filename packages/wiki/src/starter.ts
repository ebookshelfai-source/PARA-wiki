export const starterFiles: Record<string, string> = {
  "index.md": "---\nokf_version: \"0.2\"\n---\n\n# Knowledge Base\n\n- [Projects](project/index.md) - Work with a defined outcome.\n- [Areas](area/index.md) - Ongoing responsibilities.\n- [Resources](resource/index.md) - Reference material.\n- [Archives](archive/index.md) - Inactive projects and material.\n",
  "log.md": "---\nokf_version: \"0.2\"\ntitle: Activity Log\ntype: log\n---\n\n# Activity Log\n\nRecord decisions, milestones, and changes here in reverse-chronological order.\n\n## {today}\n\n- Initialized knowledge base with OKF v0.2 starter bundle.\n",
  "project/index.md": "# Projects\n\n- [Example project](example/index.md)\n",
  "project/example/index.md": "# Example project\n\n- [Overview](overview.md)\n",
  "project/example/overview.md": "---\ntitle: Example project\ntype: concept\ndescription: Demonstrates project navigation and lifecycle tags.\ntags:\n  - project/example\n  - type/plan\n  - status/active\n---\n\n# Example project\n\n## Goal\n\nDefine one outcome and the evidence that will show it is complete.\n\n## References\n\n- [Getting Started](../../resource/reference/getting-started.md)\n",
  "area/index.md": "# Areas\n",
  "resource/index.md": "# Resources\n\n- [Reference](reference/index.md) - Example knowledge documents.\n",
  "archive/index.md": "# Archives\n",
  "resource/reference/index.md": "# Reference\n\n* [Getting Started](getting-started.md) - OKF v0.2 example reference note. 검토 대기\n",
  "resource/reference/getting-started.md": "---\nokf_version: \"0.2\"\ntitle: Getting Started with llm-kms-wiki\ntype: concept\ndescription: An example concept to illustrate the OKF v0.2 structure.\nstatus: draft\ntags:\n  - type/reference\n  - topic/knowledge-mgmt\n  - status/draft\n---\n\n# Getting Started with llm-kms-wiki\n\nThis is an example reference note. Replace it with your own reviewed knowledge.\n\n## Purpose\n\nSummarise what this concept captures and why it matters.\n\n## Notes\n\nAdd your observations, references, and key decisions here.\n\n## Sources\n\nList your sources as a YAML list in the frontmatter (`sources:`) or inline here.\n",
  ".knowledge-contract.json": "{\"knowledge_contract\": \"1\"}\n"
};
