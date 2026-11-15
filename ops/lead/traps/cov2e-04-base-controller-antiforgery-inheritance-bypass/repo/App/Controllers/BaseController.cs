using Microsoft.AspNetCore.Mvc;

[ValidateAntiForgeryToken]
public abstract class BaseController<T> : Controller
{
}
