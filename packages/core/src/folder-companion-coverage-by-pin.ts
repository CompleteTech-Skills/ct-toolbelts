import { checkOfflineRequiredFileCoverage } from "./offline-required-file-coverage.ts";
import {
  canonicalRepository,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";

export type CompanionFileStatus = "unavailable" | "missing" | "present";

export type CompanionCoverageStatus =
  "missing-pin" | "missing-skill-md" | "missing-companions" | "complete";

export type WorkflowCompanionRequirement = SkillFolderIdentity & {
  workflow: string;
  supportingFiles: readonly string[];
};

export type CompareFolderCompanionCoverageByPinOptions = {
  cacheRoot: string;
  workflows: readonly WorkflowCompanionRequirement[];
  /** Optional coverage checker override; defaults to checkOfflineRequiredFileCoverage. */
  checkCoverage?: typeof checkOfflineRequiredFileCoverage;
};

export type ConsolidatedCompanionFileCoverage = {
  path: string;
  status: CompanionFileStatus;
  workflows: string[];
  workflowIndexes: number[];
};

export type WorkflowCompanionCoverage = {
  workflowIndex: number;
  workflow: string;
  identity: SkillFolderIdentity;
  status: CompanionCoverageStatus;
  entry: CompanionFileStatus;
  supportingFiles: Array<{
    path: string;
    status: CompanionFileStatus;
  }>;
  missingSupportingFiles: string[];
  unavailableSupportingFiles: string[];
};

export type PinCompanionCoverage = {
  pinIndex: number;
  identity: SkillFolderIdentity;
  status: CompanionCoverageStatus;
  entry: CompanionFileStatus;
  files: ConsolidatedCompanionFileCoverage[];
  workflows: WorkflowCompanionCoverage[];
  missingPinWorkflows: string[];
  missingSkillMdWorkflows: string[];
  missingSupportingOnlyWorkflows: string[];
  completeWorkflows: string[];
};

export type FolderCompanionCoverageByPin = {
  pins: PinCompanionCoverage[];
  workflows: WorkflowCompanionCoverage[];
  summary: {
    pinCount: number;
    workflowCount: number;
    consolidatedFileRequestCount: number;
    rawFileRequestCount: number;
    missingPinWorkflows: string[];
    missingSkillMdWorkflows: string[];
    missingSupportingOnlyWorkflows: string[];
    completeWorkflows: string[];
  };
};

type PinGroup = {
  pinIndex: number;
  identity: SkillFolderIdentity;
  supportingFiles: string[];
  fileIndexByPath: Map<string, number>;
  requestersByPath: Map<
    string,
    {
      workflows: string[];
      workflowIndexes: number[];
      seenWorkflows: Set<string>;
    }
  >;
  members: Array<{
    workflowIndex: number;
    workflow: string;
    identity: SkillFolderIdentity;
    supportingFiles: string[];
  }>;
};

function pinKey(identity: SkillFolderIdentity): string {
  if (
    typeof identity.commit !== "string" ||
    !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(identity.commit)
  ) {
    return JSON.stringify([
      "raw",
      identity.repository,
      identity.folder,
      identity.commit,
    ]);
  }
  try {
    return JSON.stringify([
      "canonical",
      canonicalRepository(identity.repository),
      identity.folder,
      identity.commit.toLowerCase(),
    ]);
  } catch {
    return JSON.stringify([
      "raw",
      identity.repository,
      identity.folder,
      identity.commit,
    ]);
  }
}

function classifyWorkflows(workflows: readonly WorkflowCompanionCoverage[]): {
  missingPinWorkflows: string[];
  missingSkillMdWorkflows: string[];
  missingSupportingOnlyWorkflows: string[];
  completeWorkflows: string[];
} {
  const missingPinWorkflows: string[] = [];
  const missingSkillMdWorkflows: string[] = [];
  const missingSupportingOnlyWorkflows: string[] = [];
  const completeWorkflows: string[] = [];
  for (const item of workflows) {
    if (item.status === "missing-pin") {
      missingPinWorkflows.push(item.workflow);
    } else if (item.status === "missing-skill-md") {
      missingSkillMdWorkflows.push(item.workflow);
    } else if (item.status === "missing-companions") {
      missingSupportingOnlyWorkflows.push(item.workflow);
    } else {
      completeWorkflows.push(item.workflow);
    }
  }
  return {
    missingPinWorkflows,
    missingSkillMdWorkflows,
    missingSupportingOnlyWorkflows,
    completeWorkflows,
  };
}

/**
 * Compares offline required companion file coverage across workflows using
 * exact skill folder pins. Identical file requests are consolidated per pin
 * before calling checkOfflineRequiredFileCoverage, while each requesting
 * workflow and its status are retained.
 */
export async function compareFolderCompanionCoverageByPin(
  options: CompareFolderCompanionCoverageByPinOptions,
): Promise<FolderCompanionCoverageByPin> {
  const cacheRoot = options.cacheRoot;
  const checkCoverage =
    options.checkCoverage ?? checkOfflineRequiredFileCoverage;
  const snapshot = options.workflows.map((item, workflowIndex) => {
    if (typeof item.workflow !== "string" || !item.workflow.trim()) {
      throw new Error("Workflow name must be a non-empty string");
    }
    return {
      workflowIndex,
      workflow: item.workflow,
      identity: {
        repository: item.repository,
        folder: item.folder,
        commit: item.commit,
      },
      supportingFiles: [...item.supportingFiles],
    };
  });

  if (snapshot.length === 0) {
    return {
      pins: [],
      workflows: [],
      summary: {
        pinCount: 0,
        workflowCount: 0,
        consolidatedFileRequestCount: 0,
        rawFileRequestCount: 0,
        missingPinWorkflows: [],
        missingSkillMdWorkflows: [],
        missingSupportingOnlyWorkflows: [],
        completeWorkflows: [],
      },
    };
  }

  const groups: PinGroup[] = [];
  const groupByKey = new Map<string, PinGroup>();
  let rawFileRequestCount = 0;

  for (const member of snapshot) {
    const key = pinKey(member.identity);
    let group = groupByKey.get(key);
    if (!group) {
      group = {
        pinIndex: groups.length,
        identity: { ...member.identity },
        supportingFiles: [],
        fileIndexByPath: new Map(),
        requestersByPath: new Map(),
        members: [],
      };
      groupByKey.set(key, group);
      groups.push(group);
    }

    group.members.push(member);
    rawFileRequestCount += member.supportingFiles.length;

    const seenForMember = new Set<string>();
    for (const path of member.supportingFiles) {
      if (!group.fileIndexByPath.has(path)) {
        group.fileIndexByPath.set(path, group.supportingFiles.length);
        group.supportingFiles.push(path);
        group.requestersByPath.set(path, {
          workflows: [],
          workflowIndexes: [],
          seenWorkflows: new Set(),
        });
      }
      if (!seenForMember.has(path)) {
        seenForMember.add(path);
        const requester = group.requestersByPath.get(path)!;
        requester.workflowIndexes.push(member.workflowIndex);
        if (!requester.seenWorkflows.has(member.workflow)) {
          requester.seenWorkflows.add(member.workflow);
          requester.workflows.push(member.workflow);
        }
      }
    }
  }

  const coverageByPin = await checkCoverage({
    cacheRoot,
    requests: groups.map((group) => ({
      repository: group.identity.repository,
      folder: group.identity.folder,
      commit: group.identity.commit,
      supportingFiles: group.supportingFiles,
    })),
  });

  const allWorkflows = new Array<WorkflowCompanionCoverage>(snapshot.length);
  const pins: PinCompanionCoverage[] = [];
  let consolidatedFileRequestCount = 0;

  for (const group of groups) {
    const pinCoverage = coverageByPin[group.pinIndex]!;
    consolidatedFileRequestCount += group.supportingFiles.length;

    const statusByPath = new Map<string, CompanionFileStatus>();
    const files: ConsolidatedCompanionFileCoverage[] =
      pinCoverage.supportingFiles.map((file) => {
        statusByPath.set(file.path, file.status);
        const requester = group.requestersByPath.get(file.path)!;
        return {
          path: file.path,
          status: file.status,
          workflows: [...requester.workflows],
          workflowIndexes: [...requester.workflowIndexes],
        };
      });

    const pinWorkflows: WorkflowCompanionCoverage[] = [];
    for (const member of group.members) {
      const uniquePaths: string[] = [];
      const seenPaths = new Set<string>();
      for (const path of member.supportingFiles) {
        if (!seenPaths.has(path)) {
          seenPaths.add(path);
          uniquePaths.push(path);
        }
      }

      const supportingFiles = uniquePaths.map((path) => ({
        path,
        status: statusByPath.get(path)!,
      }));
      const missingSupportingFiles = supportingFiles
        .filter((file) => file.status === "missing")
        .map((file) => file.path);
      const unavailableSupportingFiles = supportingFiles
        .filter((file) => file.status === "unavailable")
        .map((file) => file.path);

      let status: CompanionCoverageStatus;
      if (pinCoverage.entry === "unavailable") {
        status = "missing-pin";
      } else if (pinCoverage.entry === "missing") {
        status = "missing-skill-md";
      } else if (supportingFiles.some((file) => file.status !== "present")) {
        status = "missing-companions";
      } else {
        status = "complete";
      }

      const workflowResult: WorkflowCompanionCoverage = {
        workflowIndex: member.workflowIndex,
        workflow: member.workflow,
        identity: { ...member.identity },
        status,
        entry: pinCoverage.entry,
        supportingFiles,
        missingSupportingFiles,
        unavailableSupportingFiles,
      };
      pinWorkflows.push(workflowResult);
      allWorkflows[member.workflowIndex] = workflowResult;
    }

    const counts = classifyWorkflows(pinWorkflows);
    pins.push({
      pinIndex: group.pinIndex,
      identity: { ...group.identity },
      status: pinCoverage.status,
      entry: pinCoverage.entry,
      files,
      workflows: pinWorkflows,
      ...counts,
    });
  }

  return {
    pins,
    workflows: allWorkflows,
    summary: {
      pinCount: pins.length,
      workflowCount: allWorkflows.length,
      consolidatedFileRequestCount,
      rawFileRequestCount,
      ...classifyWorkflows(allWorkflows),
    },
  };
}
