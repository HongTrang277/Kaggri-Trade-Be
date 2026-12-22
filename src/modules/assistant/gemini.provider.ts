import { Injectable, HttpException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { GoogleGenAI, Type, type Content, type FunctionDeclaration } from '@google/genai';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaService } from '../../database/prisma.service.js';
import { ASSISTANT_LIMITS, ASSISTANT_MODEL, type AssistantTool } from './assistant.types.js';

@Injectable()
export class GeminiProvider {
  private readonly logger = new Logger(GeminiProvider.name);
  constructor(private readonly db:PrismaService) {}
  available(){return process.env.ASSISTANT_ENABLED==='true' && Boolean(process.env.GEMINI_API_KEY?.trim()) && (!process.env.GEMINI_MODEL||process.env.GEMINI_MODEL===ASSISTANT_MODEL);}
  async generate(userId:string,requestId:string,contents:Content[],systemInstruction:string,tools:AssistantTool[],signal:AbortSignal){
    try {
      return await this.generateAttempt(userId,requestId,contents,systemInstruction,tools,signal);
    } catch(error) {
      if (!(error instanceof GeminiTemporarilyUnavailable) || signal.aborted) throw error;
      try { await delay(1_000, undefined, {signal}); }
      catch { throw new ServiceUnavailableException('Gemini phản hồi quá lâu. Vui lòng thử lại.'); }
      return this.generateAttempt(userId,requestId,contents,systemInstruction,tools,signal);
    }
  }
  private async generateAttempt(userId:string,requestId:string,contents:Content[],systemInstruction:string,tools:AssistantTool[],signal:AbortSignal){
    if(!this.available()) throw new ServiceUnavailableException('Kaggri Assistant chưa được cấu hình Gemini.');
    const functionDeclarations:FunctionDeclaration[]=tools.map(t=>({name:t.name,description:t.description,parameters:{type:Type.OBJECT,properties:Object.fromEntries(Object.entries(t.args).map(([k,v])=>[k,{type:v.type==='NUMBER'?Type.NUMBER:Type.STRING,description:v.description}])),required:t.required??[]}}));
    const estimated=Buffer.byteLength(JSON.stringify({contents,systemInstruction,functionDeclarations}),'utf8')+ASSISTANT_LIMITS.output;
    const start=Date.now();
    const log=await this.db.$transaction(async tx=>{
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(603115)::text`;
      const window=await tx.assistantUsageLog.aggregate({where:{createdAt:{gte:new Date(Date.now()-60000)}},_count:true,_sum:{inputTokens:true,outputTokens:true}});
      if(window._count>=ASSISTANT_LIMITS.rpm||(window._sum.inputTokens??0)+(window._sum.outputTokens??0)+estimated>ASSISTANT_LIMITS.tpm) throw new HttpException('Đã đạt giới hạn Gemini mỗi phút. Hãy thử lại sau.',429);
      return tx.assistantUsageLog.create({data:{userId,requestId,modelName:ASSISTANT_MODEL,promptVersion:'ai03-1',inputTokens:estimated,outputTokens:0,latencyMs:0,status:'PENDING'}});
    });
    const ai=new GoogleGenAI({apiKey:process.env.GEMINI_API_KEY!,httpOptions:{retryOptions:{attempts:1}}});
    const attemptSignal=AbortSignal.any([signal,AbortSignal.timeout(12_000)]);
    let response;
    try {
      response=await ai.models.generateContent({model:ASSISTANT_MODEL,contents,config:{systemInstruction,...(functionDeclarations.length?{tools:[{functionDeclarations}]}:{}),maxOutputTokens:ASSISTANT_LIMITS.output,temperature:0.2,abortSignal:attemptSignal,automaticFunctionCalling:{disable:true}}});
    } catch(error){
      await this.db.assistantUsageLog.update({where:{id:log.id},data:{status:'FAILED',latencyMs:Date.now()-start}});
      const status=Number((error as {status?:number}).status);
      this.logger.warn(`Gemini request ${requestId} failed (${attemptSignal.aborted?'timeout':Number.isInteger(status)?'HTTP '+status:'transport error'})`);
      if(status===429) throw new HttpException('Gemini đã hết hạn mức. Vui lòng thử lại sau.',429);
      if(attemptSignal.aborted) throw new GeminiTemporarilyUnavailable('Gemini phản hồi quá lâu. Vui lòng thử lại.');
      if(status===503) throw new GeminiTemporarilyUnavailable('Gemini đang tạm thời quá tải. Vui lòng thử lại sau.');
      throw new ServiceUnavailableException(signal.aborted?'Gemini phản hồi quá lâu. Vui lòng thử lại.':'Không kết nối được Gemini. Kiểm tra cấu hình hoặc thử lại.');
    }
    await this.db.assistantUsageLog.update({where:{id:log.id},data:{status:'SUCCESS',latencyMs:Date.now()-start,inputTokens:response.usageMetadata?.promptTokenCount??estimated,outputTokens:response.usageMetadata?.candidatesTokenCount??0}});
    return response;
  }
}

class GeminiTemporarilyUnavailable extends ServiceUnavailableException {}
