import * as path from "node:path";
import {Duration,RemovalPolicy,Size,Stack} from "aws-cdk-lib";
import {AttributeType,BillingMode,ProjectionType,StreamViewType,Table} from "aws-cdk-lib/aws-dynamodb";
import {Rule,Schedule} from "aws-cdk-lib/aws-events";
import {LambdaFunction} from "aws-cdk-lib/aws-events-targets";
import {PolicyStatement} from "aws-cdk-lib/aws-iam";
import {FilterCriteria,LayerVersion,Runtime,StartingPosition} from "aws-cdk-lib/aws-lambda";
import {DynamoEventSource} from "aws-cdk-lib/aws-lambda-event-sources";
import {NodejsFunction} from "aws-cdk-lib/aws-lambda-nodejs";
import {LogGroup,RetentionDays} from "aws-cdk-lib/aws-logs";
import type {Bucket} from "aws-cdk-lib/aws-s3";
import {Construct} from "constructs";

// Never enable by a frontend flag. An operator must review a specific
// same-account FFmpeg layer version and a bounded cohort of account hashes.
export function processingConfig(stack:Stack){
  const layer:unknown=stack.node.tryGetContext("rehearsalFfmpegLayer");
  const hashes:unknown=stack.node.tryGetContext("rehearsalProcessingOwners");
  if(layer===undefined&&hashes===undefined)return;
  const owners=typeof hashes==="string"?[...new Set(hashes.split(","))]:[];
  const prefix="arn:aws:lambda:"+stack.region+":"+stack.account+":layer:";
  if(typeof layer!=="string"||!layer.startsWith(prefix)||!/^[-A-Za-z0-9_]+:[1-9][0-9]*$/.test(layer.slice(prefix.length))||
    owners.length<1||owners.length>8||owners.some(o=>!/^[a-f0-9]{64}$/.test(o)))
    throw Error("Provide a pinned local FFmpeg layer ARN and 1–8 verified rehearsal owner hashes.");
  return {layer,owners};
}

export class RehearsalProcessing extends Construct {
  constructor(scope:Stack,api:NodejsFunction,reports:Table,recordings:Bucket,
    {layer,owners}:NonNullable<ReturnType<typeof processingConfig>>){
    super(scope,"RehearsalProcessing");
    const jobs=new Table(this,"Jobs",{
      partitionKey:{name:"pk",type:AttributeType.STRING},sortKey:{name:"sk",type:AttributeType.STRING},
      billingMode:BillingMode.PAY_PER_REQUEST,stream:StreamViewType.NEW_IMAGE,
      pointInTimeRecoverySpecification:{pointInTimeRecoveryEnabled:true},
      deletionProtection:true,removalPolicy:RemovalPolicy.RETAIN,
    });
    jobs.addGlobalSecondaryIndex({indexName:"due-index",projectionType:ProjectionType.KEYS_ONLY,
      partitionKey:{name:"queue",type:AttributeType.STRING},sortKey:{name:"due",type:AttributeType.NUMBER}});
    const options={REHEARSAL_JOBS_TABLE:jobs.tableName,REHEARSAL_PROCESSING_OWNERS:owners.join(",")};
    for(const [key,value] of Object.entries(options))api.addEnvironment(key,value);
    const worker=new NodejsFunction(this,"Worker",{
      entry:path.join(__dirname,"..","lambda","rehearsal-worker.ts"),runtime:Runtime.NODEJS_22_X,
      layers:[LayerVersion.fromLayerVersionArn(this,"Media",layer)],
      memorySize:4096,ephemeralStorageSize:Size.mebibytes(2048),timeout:Duration.minutes(15),
      logGroup:new LogGroup(this,"WorkerLogs",{retention:RetentionDays.ONE_WEEK}),
      environment:{...options,TABLE_NAME:reports.tableName,REHEARSAL_BUCKET:recordings.bucketName},
      bundling:{minify:true,target:"node22",externalModules:[]},
    });
    const leading=(keys:string[])=>({"ForAllValues:StringEquals":{"dynamodb:LeadingKeys":keys},
      Null:{"dynamodb:LeadingKeys":"false"}});
    api.addToRolePolicy(new PolicyStatement({resources:[jobs.tableArn],conditions:leading(owners),
      actions:["dynamodb:GetItem","dynamodb:UpdateItem","dynamodb:PutItem","dynamodb:ConditionCheckItem"]}));
    worker.addToRolePolicy(new PolicyStatement({resources:[jobs.tableArn],conditions:leading(owners),
      actions:["dynamodb:GetItem","dynamodb:UpdateItem"]}));
    worker.addToRolePolicy(new PolicyStatement({resources:[jobs.tableArn+"/index/due-index"],
      conditions:leading(owners.flatMap(o=>["process#"+o,"verify#"+o])),actions:["dynamodb:Query"]}));
    worker.addToRolePolicy(new PolicyStatement({resources:[reports.tableArn],
      conditions:leading(owners.map(o=>"REHEARSAL_REPORTS#"+o)),actions:["dynamodb:GetItem","dynamodb:UpdateItem","dynamodb:PutItem"]}));
    const copies=owners.map(o=>recordings.arnForObjects("accounts/"+o+"/listening/v1/*/recording.m4a"));
    worker.addToRolePolicy(new PolicyStatement({actions:["s3:GetObject"],resources:[
      ...copies,...owners.flatMap(o=>["recording.*","activity.json"].map(file=>recordings.arnForObjects("accounts/"+o+"/rehearsals/*/"+file))),
    ]}));
    worker.addToRolePolicy(new PolicyStatement({actions:["s3:PutObject"],resources:copies,
      conditions:{StringEquals:{"s3:if-none-match":"*"}}}));
    worker.addEventSource(new DynamoEventSource(jobs,{
      startingPosition:StartingPosition.TRIM_HORIZON,batchSize:1,retryAttempts:2,maxRecordAge:Duration.hours(1),
      filters:[FilterCriteria.filter({dynamodb:{NewImage:{phase:{S:["queued"]}}}})],
    }));
    new Rule(this,"Reconcile",{schedule:Schedule.rate(Duration.minutes(5)),targets:[new LambdaFunction(worker,{retryAttempts:0})]});
  }
}
