/* Independent moment-form reference for the Modelica D3Q19 collision operator.
   Included by the native lattice runner to exercise the same compiled FMI ABI. */
static uint32_t audit_seed = 5613;
static double sample_uniform(void) {
    audit_seed = 1664525u * audit_seed + 1013904223u;
    return audit_seed / 4294967296.;
}

static int check_kernel(void) {
    fmi3Instance model=fmi3InstantiateCoSimulation("audit",FLOW_TOKEN,NULL,0,0,0,0,NULL,0,NULL,NULL,NULL);
    if (!model) return 1;
    check(fmi3EnterInitializationMode(model,0,0,0,0,0));
    double inputs[31]={0}, actual[26], peak=0;
    const int *axes[3] = {cx,cy,cz};
    double weights[19];
    for(int q=0;q<19;q++) inputs[q]=weights[q]=q==0?1./3:q<=6?1./18:1./36;
    inputs[23]=.001; inputs[24]=.16; inputs[25]=inputs[26]=inputs[27]=1;
    check(fmi3SetFloat64(model,input_refs,8,inputs,31));
    check(fmi3ExitInitializationMode(model));
    for(int trial=0;trial<120;trial++) {
        double rho=0, momentum[3]={0}, stress[3][3]={{0}}, tensor[3][3], normal[3];
        double expected[26], u[3], du[3]={0}, speed2=0;
        for(int q=0;q<19;q++) {
            inputs[q]=weights[q]*(.85+.3*sample_uniform());
            rho+=inputs[q];
            for(int i=0;i<3;i++) momentum[i]+=inputs[q]*axes[i][q];
        }
        inputs[19]=trial%3==0 ? 0 : trial%3==1 ? 1 : sample_uniform();
        inputs[20]=16*sample_uniform()-8; inputs[21]=16*sample_uniform()-8;
        inputs[22]=trial%2 ? -.011 : .011; inputs[23]=.0001+.0019*sample_uniform();
        const double wall[3]={0,-inputs[22]*inputs[21],inputs[22]*inputs[20]};
        for(int i=0;i<3;i++) { u[i]=momentum[i]/rho; speed2+=u[i]*u[i]; normal[i]=2*sample_uniform()-1; }
        double norm=hypot(normal[0],hypot(normal[1],normal[2]));
        for(int i=0;i<3;i++) for(int j=0;j<3;j++) {
            tensor[i][j]=trial%2 ? normal[i]*normal[j]/(norm*norm) : i==j;
            du[i]+=inputs[19]*tensor[i][j]*(wall[j]-u[j]);
        }
        inputs[25]=tensor[0][0]; inputs[26]=tensor[1][1]; inputs[27]=tensor[2][2];
        inputs[28]=tensor[0][1]; inputs[29]=tensor[0][2]; inputs[30]=tensor[1][2];
        for(int q=0;q<19;q++) {
            double cu=cx[q]*u[0]+cy[q]*u[1]+cz[q]*u[2];
            double neq=inputs[q]-rho*weights[q]*(1+3*cu+4.5*cu*cu-1.5*speed2);
            for(int i=0;i<3;i++) for(int j=0;j<3;j++) stress[i][j]+=axes[i][q]*axes[j][q]*neq;
        }
        double magnitude=0;
        for(int i=0;i<3;i++) for(int j=0;j<3;j++) magnitude+=stress[i][j]*stress[i][j];
        const double tau0=.5+3*inputs[23];
        const double tau=.5*(tau0+sqrt(tau0*tau0+18*.16*.16*sqrt(2*magnitude)/rho));
        speed2=0;
        for(int i=0;i<3;i++) {
            expected[19+i]=-rho*du[i]; expected[22+i]=u[i]+.5*du[i];
            u[i]+=du[i]; speed2+=u[i]*u[i];
        }
        expected[25]=(rho-1)/3;
        for(int q=0;q<19;q++) {
            double cu=cx[q]*u[0]+cy[q]*u[1]+cz[q]*u[2];
            double projected=-(stress[0][0]+stress[1][1]+stress[2][2])/3;
            for(int i=0;i<3;i++) for(int j=0;j<3;j++) projected+=axes[i][q]*stress[i][j]*axes[j][q];
            expected[q]=weights[q]*(rho*(1+3*cu+4.5*cu*cu-1.5*speed2)+(1-1/tau)*4.5*projected);
        }
        check(fmi3SetFloat64(model,input_refs,8,inputs,31));
        check(fmi3GetFloat64(model,output_refs,4,actual,26));
        double mass=0, force_balance[3]={actual[19],actual[20],actual[21]};
        for(int q=0;q<26;q++) {
            double error=fabs(actual[q]-expected[q]);
            if (!(error<=2e-13)) { fprintf(stderr,"Trial %d, output %d error %g\n",trial,q,error); return 1; }
            peak=fmax(peak,error);
            if(q<19) {
                mass+=actual[q];
                for(int i=0;i<3;i++) force_balance[i]+=actual[q]*axes[i][q];
            }
        }
        if (!(fabs(mass-rho)<=2e-13)) return 1;
        for(int i=0;i<3;i++) if (!(fabs(force_balance[i]-momentum[i])<=2e-13)) return 1;
    }
    fmi3FreeInstance(model);
    printf("120 collision cases passed. Peak difference %.9g lattice units.\n",peak);
    return 0;
}
