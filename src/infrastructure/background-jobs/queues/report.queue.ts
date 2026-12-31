import { Queue } from 'bullmq';
import { redisConnection } from '../config/redis.config';
import { QUEUE_NAMES } from '../constants/queue-names.constant';

export const reportQueue = new Queue(QUEUE_NAMES.REPORT, { connection: redisConnection });