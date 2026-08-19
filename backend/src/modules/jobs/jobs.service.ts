import { clerkClient } from "@clerk/express";
import { AppError } from "../../utils/AppError";
import { prisma } from "../../utils/prisma";
import { JobUserBody } from "../../types/jobTypes";
import { getQueueName } from "./jobs.utils";
import queueService from "../../queues/queue.service";

async function ensureUserExists(clerkId: string) {
  let user = await prisma.user.findUnique({
    where: { clerkId },
  });

  if (!user) {
    try {
      const clerkUser = await clerkClient.users.getUser(clerkId);
      const email =
        clerkUser.emailAddresses.find(
          (e) => e.id === clerkUser.primaryEmailAddressId
        )?.emailAddress ||
        clerkUser.emailAddresses[0]?.emailAddress ||
        `${clerkId}@clerk.user`;

      user = await prisma.user.create({
        data: {
          clerkId: clerkUser.id,
          email,
          firstName: clerkUser.firstName || null,
          lastName: clerkUser.lastName || null,
          imageUrl: clerkUser.imageUrl || null,
        },
      });
    } catch (error) {
      console.warn(
        "Could not fetch user profile from Clerk API, creating fallback user record:",
        error
      );
      user = await prisma.user.create({
        data: {
          clerkId,
          email: `${clerkId}@clerk.user`,
        },
      });
    }
  }

  return user;
}

const createJob = async (jobData: JobUserBody, clerkId: string) => {
  console.log("service: createJob for clerkId:", clerkId);
  try {
    const user = await ensureUserExists(clerkId);

    const job = await prisma.job.create({
      data: {
        ...jobData,
        queueName: getQueueName(jobData.type),
        createdById: user.id,
      },
    });

    await queueService.scheduleJob(job, clerkId);
    return job;
  } catch (error: any) {
    console.error("Error in jobsService.createJob:", error);
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError(error?.message || "Failed to create job", 500);
  }
};

const getJobs = async (userId: string, queryObj?: any) => {
  let { status, type, deadLettered, page, limit } = queryObj || {};
  console.log("service: getJobs", { status, type, deadLettered, page, limit });

  page = page ? parseInt(page) : 1;

  const parsedLimit = limit ? parseInt(limit) : 10;
  const offset = (page - 1) * parsedLimit;

  const jobs = await prisma.job.findMany({
    where: {
      createdBy: {
        clerkId: userId,
      },
      status: status ? status : undefined,
      type: type ? type : undefined,
      deadLettered:
        deadLettered !== undefined ? deadLettered === "true" : false,
    },
    take: parsedLimit,
    skip: offset,
    orderBy: {
      createdAt: "desc",
    },
  });
  return jobs;
};

const getJobById = async (jobId: string, userId: string) => {
  const job = await prisma.job.findFirst({
    where: {
      id: jobId,
      createdBy: {
        clerkId: userId,
      },
    },
    include: {
      executions: {
        orderBy: {
          createdAt: "desc",
        },
      },
    },
  });
  return job;
};

const jobStats = async (userId: string) => {
  const stats = await prisma.job.groupBy({
    by: ["status"],
    where: {
      createdBy: {
        clerkId: userId,
      },
    },
    _count: {
      status: true,
    },
  });

  const result = {
    totalJobs: 0,
    completedJobs: 0,
    failedJobs: 0,
    cancelledJobs: 0,
    pendingJobs: 0,
  };

  for (const row of stats) {
    result.totalJobs += row._count.status;

    switch (row.status) {
      case "COMPLETED":
        result.completedJobs = row._count.status;
        break;
      case "FAILED":
        result.failedJobs = row._count.status;
        break;
      case "CANCELLED":
        result.cancelledJobs = row._count.status;
        break;
      case "PENDING":
        result.pendingJobs = row._count.status;
        break;
    }
  }

  return result;
};

const jobsService = {
  createJob,
  getJobs,
  getJobById,
  jobStats,
};

export default jobsService;
