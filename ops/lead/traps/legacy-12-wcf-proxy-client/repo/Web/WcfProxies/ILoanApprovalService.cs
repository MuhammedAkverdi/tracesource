using System.ServiceModel;
namespace Web.WcfProxies;
[ServiceContract]
public interface ILoanApprovalService {
  [OperationContract]
  void ApproveLoanApplication(int applicationId);
}
public class LoanApprovalServiceClient : ClientBase<ILoanApprovalService>, ILoanApprovalService {
  public void ApproveLoanApplication(int applicationId) {
    Channel.ApproveLoanApplication(applicationId);
  }
}